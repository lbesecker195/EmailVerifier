import crypto from 'node:crypto';

export const usd = (micro) => Number((micro / 1e6).toFixed(6));

export function newKey() {
  const key = `ev_${crypto.randomBytes(24).toString('base64url')}`;
  return { key, hash: hashKey(key), prefix: key.slice(0, 10) };
}

export const hashKey = (key) => crypto.createHash('sha256').update(key).digest('hex');

/** The key from X-Api-Key, or from "Authorization: Bearer <key>". */
export function keyFrom(req) {
  const header = req.headers['x-api-key'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (m) return m[1];
  }
  return null;
}

export const WEBHOOK_PATH = '/v1/stripe/webhook';
const WEBHOOK_EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired'];

/** True when `header` (Stripe-Signature) signs these exact bytes with `secret`, within Stripe's own 5 minutes. */
export function signedByStripe(raw, header, secret, now = Date.now()) {
  const parts = String(header || '').split(',').map((p) => p.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1] || '';
  if (!secret || !/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return parts.some(([k, v]) => {
    const given = k === 'v1' ? Buffer.from(v || '', 'hex') : null;
    return given?.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

/**
 * Card top-ups through Stripe Checkout. Stripe's webhook credits a session as soon as it is paid.
 * The return page, reading the account and a slow timer ask Stripe as well, so a lost event costs
 * the buyer nothing. Every session is tagged metadata.app = "email_verifier": the other apps on the
 * Stripe account leave ours alone, and we leave theirs, though every endpoint is sent them all.
 */
export function createStripe({ config, db, fetchImpl = globalThis.fetch }) {
  const enabled = Boolean(config.stripeSecretKey);
  const webhookEnabled = enabled && Boolean(config.stripeWebhookSecret);
  // With the webhook on, the timer only catches what it missed.
  const sweepMinutes = webhookEnabled ? 360 : 10;
  const APP = 'email_verifier';

  async function api(method, path, params) {
    const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${config.stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params ? new URLSearchParams(params).toString() : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json();
    if (!res.ok) throw Object.assign(new Error(body?.error?.message || `stripe ${res.status}`), { status: res.status });
    return body;
  }

  const step = config.topupStepUsd;
  const checksPerStep = Math.round((step * 1e6) / config.priceMicro);

  /**
   * One line item of $5 of credit, quantity = amount / 5. The buyer can change the quantity on
   * Stripe's page, so the credit is read back from what was actually paid, never from the request.
   */
  async function checkout(account, amountUsd) {
    const quantity = Math.round(amountUsd / step);
    const session = await api('POST', 'checkout/sessions', {
      mode: 'payment',
      'line_items[0][quantity]': String(quantity),
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(Math.round(step * 100)),
      'line_items[0][price_data][product_data][name]': `${config.brand} credit: $${step} (${checksPerStep.toLocaleString('en-US')} checks)`,
      'line_items[0][adjustable_quantity][enabled]': 'true',
      'line_items[0][adjustable_quantity][minimum]': '1',
      'line_items[0][adjustable_quantity][maximum]': String(Math.floor(config.maxTopupUsd / step)),
      success_url: `${config.baseUrl}/topup/return?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${config.baseUrl}/pricing`,
      client_reference_id: String(account.id),
      customer_email: account.email,
      'metadata[app]': APP,
      'metadata[account_id]': String(account.id),
      'payment_intent_data[metadata][app]': APP,
      'payment_intent_data[metadata][account_id]': String(account.id),
    });
    db.createTopup(session.id, account.id, Math.round(amountUsd * 1e6));
    return session;
  }

  /** Act on a session as Stripe describes it: credit it once if paid, close it if it expired. */
  function apply(row, session) {
    const ours = session.metadata?.app === APP && String(session.metadata?.account_id) === String(row.account_id);
    if (session.payment_status === 'paid' && ours && session.currency === 'usd' && Number.isInteger(session.amount_subtotal)) {
      // Cents to micro-USD: what the buyer paid for, after any quantity change on Stripe's page.
      db.creditTopup(row.session_id, session.amount_subtotal * 10_000);
      return { status: 'credited', row: db.topup(row.session_id) };
    }
    if (session.status === 'expired') {
      db.expireTopup(row.session_id);
      return { status: 'expired', row };
    }
    return { status: 'pending', row };
  }

  /** Ask Stripe about a session, unless it is already credited or expired. */
  async function settle(sessionId) {
    const row = db.topup(sessionId);
    if (!row) return { status: 'not_found' };
    if (row.status !== 'pending') return { status: row.status, row };
    return apply(row, await api('GET', `checkout/sessions/${encodeURIComponent(sessionId)}`));
  }

  /** One signed event. Returns what became of it; anything that is not our top-up is 'ignored'. */
  function handleEvent(event) {
    const session = event?.data?.object;
    if (!WEBHOOK_EVENTS.includes(event?.type) || session?.metadata?.app !== APP) return 'ignored';
    const row = db.topup(String(session.id));
    if (!row) return 'ignored';
    return row.status === 'pending' ? apply(row, session).status : row.status;
  }

  /**
   * Have Stripe send its events here. Stripe tells the signing secret once, when the endpoint is
   * made, so `secret` is only in the answer then.
   */
  async function ensureWebhook() {
    const url = config.baseUrl + WEBHOOK_PATH;
    const events = Object.fromEntries(WEBHOOK_EVENTS.map((e, i) => [`enabled_events[${i}]`, e]));
    const { data } = await api('GET', 'webhook_endpoints?limit=100');
    const existing = data.find((e) => e.url === url);
    if (!existing) {
      const made = await api('POST', 'webhook_endpoints', { url, ...events, description: `${config.brand} top-ups`, 'metadata[app]': APP });
      return { status: 'created', id: made.id, url, secret: made.secret };
    }
    if (!config.stripeWebhookSecret) {
      throw new Error(`Stripe already sends events to ${url} (${existing.id}), but its signing secret is not in STRIPE_WEBHOOK_SECRET. Copy it from the Stripe dashboard, or delete that endpoint there and run this again.`);
    }
    if (existing.status === 'enabled' && WEBHOOK_EVENTS.every((e) => existing.enabled_events.includes(e))) return { status: 'unchanged', id: existing.id, url };
    await api('POST', `webhook_endpoints/${existing.id}`, { ...events, disabled: 'false' });
    return { status: 'updated', id: existing.id, url };
  }

  const settleAll = async (rows) => {
    for (const t of rows) {
      try { await settle(t.session_id); } catch { /* try again on the next pass */ }
    }
  };

  /** Credit any recent paid session of this account the buyer never came back from. */
  async function reconcile(accountId) {
    if (!enabled) return;
    await settleAll(db.pendingTopups(accountId, new Date(Date.now() - 2 * 86400_000).toISOString()));
  }

  /** The same for every account; run on a timer so a buyer who closed the tab is still credited. */
  async function sweep() {
    if (!enabled) return;
    await settleAll(db.allPendingTopups(new Date(Date.now() - 2 * 86400_000).toISOString()));
  }

  return { enabled, webhookEnabled, sweepMinutes, step, checksPerStep, checkout, settle, handleEvent, ensureWebhook, reconcile, sweep };
}
