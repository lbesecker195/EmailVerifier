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

/**
 * Card top-ups through Stripe Checkout, with no webhook: a session is credited when
 * the buyer lands on the return page, or the next time the account is read. Every
 * session is tagged metadata.app = "email_verifier" so the other apps sharing the
 * Stripe account leave it alone.
 */
export function createStripe({ config, db, fetchImpl = globalThis.fetch }) {
  const enabled = Boolean(config.stripeSecretKey);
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

  /** Ask Stripe whether a session is paid, and credit it once if so. */
  async function settle(sessionId) {
    const row = db.topup(sessionId);
    if (!row) return { status: 'not_found' };
    if (row.status === 'credited') return { status: 'credited', row };
    const session = await api('GET', `checkout/sessions/${encodeURIComponent(sessionId)}`);
    const ours = session.metadata?.app === APP && String(session.metadata?.account_id) === String(row.account_id);
    if (session.payment_status === 'paid' && ours && session.currency === 'usd' && Number.isInteger(session.amount_subtotal)) {
      // Cents to micro-USD: what the buyer paid for, after any quantity change on Stripe's page.
      db.creditTopup(sessionId, session.amount_subtotal * 10_000);
      return { status: 'credited', row: db.topup(sessionId) };
    }
    return { status: session.status === 'expired' ? 'expired' : 'pending', row };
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
    await settleAll(db.allPendingTopups(new Date(Date.now() - 86400_000).toISOString()));
  }

  return { enabled, step, checksPerStep, checkout, settle, reconcile, sweep };
}
