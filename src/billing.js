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

  async function checkout(account, amountUsd) {
    const session = await api('POST', 'checkout/sessions', {
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(Math.round(amountUsd * 100)),
      'line_items[0][price_data][product_data][name]': `${config.brand} credit`,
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
    if (session.payment_status === 'paid' && session.metadata?.app === APP && String(session.metadata?.account_id) === String(row.account_id)) {
      db.creditTopup(sessionId);
      return { status: 'credited', row: db.topup(sessionId) };
    }
    return { status: session.status === 'expired' ? 'expired' : 'pending', row };
  }

  /** Credit any recent paid session the buyer never came back from. */
  async function reconcile(accountId) {
    if (!enabled) return;
    const since = new Date(Date.now() - 2 * 86400_000).toISOString();
    for (const t of db.pendingTopups(accountId, since)) {
      try { await settle(t.session_id); } catch { /* try again next read */ }
    }
  }

  return { enabled, checkout, settle, reconcile };
}
