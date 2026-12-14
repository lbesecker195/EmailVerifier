import { parseAddress } from './address.js';
import { contactSignals } from './contact.js';
import { RateLimiter, ipBucket } from './limits.js';
import { newKey, hashKey, keyFrom, usd, signedByStripe, WEBHOOK_PATH } from './billing.js';
import * as pages from './pages.js';

const MAX_BODY = 16 * 1024;
// What nginx lets through (deploy/nginx-site.conf).
const WEBHOOK_MAX_BODY = 32 * 1024;
const FIELD_MAX = 200;

class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}

/** The request handler. Everything it needs is passed in, so tests build one with fakes. */
export function createApp({ config, db, verifier, stripe, analytics, clock = () => new Date() }) {
  const perKey = new RateLimiter(config.perKeyPerMinute, 60_000);
  const keyCreation = new RateLimiter(config.keysPerIpPerHour, 3600_000);
  const price = usd(config.priceMicro);

  const clientIp = (req) => (config.trustProxy && req.headers['x-real-ip']) || req.socket.remoteAddress || '';

  async function readRaw(req, max = MAX_BODY) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > max) throw new HttpError(413, 'body_too_large', `Request body is over ${max / 1024} KB.`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function readBody(req) {
    if (req.method !== 'POST') return {};
    const text = (await readRaw(req)).toString('utf8').trim();
    if (!text) return {};
    const type = String(req.headers['content-type'] || '');
    if (type.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(text));
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* fall through */ }
    throw new HttpError(400, 'invalid_json', 'Send a JSON object body, or use query parameters.');
  }

  function authenticate(req) {
    const key = keyFrom(req);
    if (!key) throw new HttpError(401, 'missing_api_key', 'Send your key in the X-Api-Key header. Get one free: POST /v1/keys.');
    const account = db.accountByKeyHash(hashKey(key));
    if (!account) throw new HttpError(401, 'invalid_api_key', 'This API key is not valid.');
    return account;
  }

  // An account can have its own limit (scripts/limit.js); the rest share the default.
  const perMinute = (account) => account.per_minute || config.perKeyPerMinute;

  function limit(account) {
    const max = perMinute(account);
    const r = perKey.allow(`acct:${account.id}`, Date.now(), max);
    if (!r.ok) throw new HttpError(429, 'rate_limited', `Over ${max} requests a minute for this key.`, { retry_after: r.retryAfter });
  }

  function str(params, name) {
    const v = params[name];
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string' && typeof v !== 'number') throw new HttpError(400, 'invalid_parameter', `${name} must be a string.`);
    const s = String(v).trim();
    if (s.length > FIELD_MAX) throw new HttpError(400, 'invalid_parameter', `${name} is over ${FIELD_MAX} characters.`);
    return s;
  }

  const truthy = (v) => v === true || v === 'true' || v === '1' || v === 1;

  // ---- API routes --------------------------------------------------------------------------

  async function createKey(req, params) {
    const r = keyCreation.allow(`ip:${clientIp(req)}`);
    if (!r.ok) throw new HttpError(429, 'rate_limited', `At most ${config.keysPerIpPerHour} new keys an hour from one address.`, { retry_after: r.retryAfter });
    const parsed = parseAddress(str(params, 'email'));
    if (!parsed.ok) throw new HttpError(400, 'invalid_email', 'Send the email address the key belongs to: {"email": "you@company.com"}.');
    const { key, hash, prefix } = newKey();
    const account = db.createAccount({
      email: parsed.email, keyHash: hash, keyPrefix: prefix, startingCredit: config.startingCreditMicro, ip: clientIp(req),
    });
    analytics.ping('key_created', { credited: account.balance_micro > 0 ? 1 : 0 });
    return [201, {
      api_key: key,
      key_prefix: prefix,
      email: account.email,
      balance_usd: usd(account.balance_micro),
      note: account.balance_micro > 0
        ? 'Store this key now: it is shown once. Starting credit is on the account.'
        : 'Store this key now: it is shown once. Starting credit is given once per email address, so this key starts at $0.',
      docs: `${config.baseUrl}/docs`,
    }];
  }

  async function account(req) {
    let acct = authenticate(req);
    if (stripe.enabled) { await stripe.reconcile(acct.id); acct = db.accountById(acct.id); }
    return [200, {
      email: acct.email,
      key_prefix: acct.key_prefix,
      balance_usd: usd(acct.balance_micro),
      calls_paid: acct.calls_paid,
      calls_free: acct.calls_free,
      requests_per_minute: perMinute(acct),
      prices: { verify_usd: price, verify_contact_usd: 0 },
      created_at: acct.created_at,
    }];
  }

  async function verifyPaid(req, params) {
    let acct = authenticate(req);
    limit(acct);
    const email = str(params, 'email');
    if (!email) throw new HttpError(400, 'missing_email', 'Send the address to check: ?email=jane@company.com');
    if (acct.balance_micro < config.priceMicro && stripe.enabled) {
      // A buyer who paid and never came back to the return page is credited here.
      await stripe.reconcile(acct.id);
      acct = db.accountById(acct.id);
    }
    if (acct.balance_micro < config.priceMicro) {
      throw new HttpError(402, 'insufficient_balance', `The balance is below the price of one check. Add credit in $${config.topupStepUsd} steps: POST /v1/topup.`, {
        balance_usd: usd(acct.balance_micro), price_usd: price, topup_step_usd: config.topupStepUsd, topup_url: `${config.baseUrl}/pricing#top-up`,
      });
    }
    const answer = await verifier.verify(email, { refresh: truthy(params.refresh) });
    // Only a verdict is billed: an "unknown" is free.
    let cost = answer.result === 'unknown' ? 0 : config.priceMicro;
    if (cost && !db.debit(acct.id, cost)) cost = 0;
    db.logLookup({ accountId: acct.id, endpoint: 'verify', email: answer.email, result: answer.result, reason: answer.reason, cached: answer.cached, costMicro: cost });
    analytics.ping('verify', { result: answer.result, cached: answer.cached ? 1 : 0 });
    const balance = db.accountById(acct.id).balance_micro;
    return [200, { ...answer, cost_usd: usd(cost), balance_usd: usd(balance) }, { 'X-Cost-Usd': usd(cost).toFixed(5), 'X-Balance-Usd': usd(balance).toFixed(5) }];
  }

  async function verifyContact(req, params) {
    const acct = authenticate(req);
    limit(acct);
    const fields = {
      email: str(params, 'email'),
      first_name: str(params, 'first_name'),
      last_name: str(params, 'last_name'),
      company: str(params, 'company'),
    };
    const missing = Object.keys(fields).filter((k) => !fields[k]);
    if (missing.length) {
      throw new HttpError(400, 'missing_fields', `Required: ${missing.join(', ')}. The email-only check is GET /v1/verify.`, { missing });
    }
    const answer = await verifier.verify(fields.email, { refresh: truthy(params.refresh) });
    const parsed = parseAddress(fields.email);
    const contact = parsed.ok
      ? contactSignals({ local: parsed.local, domain: parsed.domain, firstName: fields.first_name, lastName: fields.last_name, company: fields.company, freeProvider: answer.checks.free_provider })
      : { first_name: fields.first_name, last_name: fields.last_name, company: fields.company, name_match: false, name_pattern: null, company_match: null };
    if (parsed.ok) {
      db.saveContact({
        email: parsed.email, firstName: fields.first_name, lastName: fields.last_name, company: fields.company, domain: parsed.domain,
        result: answer.result, namePattern: contact.name_pattern, companyMatch: contact.company_match, accountId: acct.id,
      });
    }
    db.countFree(acct.id);
    db.logLookup({ accountId: acct.id, endpoint: 'verify_contact', email: answer.email, result: answer.result, reason: answer.reason, cached: answer.cached, costMicro: 0 });
    analytics.ping('verify_contact', { result: answer.result, name_match: contact.name_match ? 1 : 0 });
    const balance = db.accountById(acct.id).balance_micro;
    return [200, { ...answer, contact, cost_usd: 0, balance_usd: usd(balance) }, { 'X-Cost-Usd': '0.00000', 'X-Balance-Usd': usd(balance).toFixed(5) }];
  }

  /** The check form on the home page: no key, a few checks a day per client address. */
  async function tryCheck(req, params) {
    const email = str(params, 'email');
    if (!email) throw new HttpError(400, 'missing_email', 'Enter an address to check.');
    const max = config.tryPerIpPerDay;
    const client = hashKey(`try:${ipBucket(clientIp(req))}`);
    const day = clock().toISOString().slice(0, 10);
    const resetsAt = `${new Date(Date.parse(day) + 86400_000).toISOString().slice(0, 10)}T00:00:00Z`;
    // A malformed address is answered without a lookup, so it does not use up a check.
    if (parseAddress(email).ok && !db.tryUse(client, day, max)) {
      const starting = config.startingCreditMicro;
      throw new HttpError(429, 'daily_limit_reached', `This connection has used its ${max} free checks for today. They come back at midnight UTC. For more, get a free API key: it starts with $${(starting / 1e6).toFixed(2)} of credit, ${Math.round(starting / config.priceMicro).toLocaleString('en-US')} checks.`, {
        limit_per_day: max, checks_left_today: 0, resets_at: resetsAt, key_url: `${config.baseUrl}/#try`,
      });
    }
    const answer = await verifier.verify(email);
    db.logLookup({ accountId: null, endpoint: 'try', email: answer.email, result: answer.result, reason: answer.reason, cached: answer.cached, costMicro: 0 });
    analytics.ping('try', { result: answer.result });
    return [200, { ...answer, limit_per_day: max, checks_left_today: Math.max(0, max - db.tryCount(client, day)), resets_at: resetsAt }];
  }

  async function topup(req, params) {
    const acct = authenticate(req);
    if (!stripe.enabled) {
      throw new HttpError(503, 'topups_unavailable', `Card top-ups are not switched on yet.${config.contactEmail ? ` Write to ${config.contactEmail}.` : ''}`);
    }
    const step = config.topupStepUsd;
    const amount = Number(params.amount_usd ?? step);
    if (!Number.isInteger(amount) || amount % step !== 0 || amount < config.minTopupUsd || amount > config.maxTopupUsd) {
      throw new HttpError(400, 'invalid_amount', `amount_usd must be a multiple of $${step}, from $${config.minTopupUsd} to $${config.maxTopupUsd}.`, { step_usd: step });
    }
    let session;
    try {
      session = await stripe.checkout(acct, amount);
    } catch (err) {
      console.error(`stripe checkout failed: ${err.message}`);
      throw new HttpError(502, 'payment_provider_error', 'The card checkout could not be started just now. Nothing was charged; try again shortly.');
    }
    analytics.ping('topup_started', { amount_usd: amount });
    return [201, {
      checkout_url: session.url,
      session_id: session.id,
      amount_usd: amount,
      checks: (amount / step) * stripe.checksPerStep,
      note: `Credit is sold in $${step} steps of ${stripe.checksPerStep.toLocaleString('en-US')} checks; the quantity can be changed on the checkout page. The balance is credited with what is paid.`,
      status_url: `${config.baseUrl}/v1/topup/${session.id}`,
    }];
  }

  async function topupStatus(req, sessionId) {
    const acct = authenticate(req);
    const row = db.topup(sessionId);
    if (!row || row.account_id !== acct.id) throw new HttpError(404, 'not_found', 'No top-up with that id on this key.');
    const r = stripe.enabled ? await stripe.settle(sessionId) : { status: row.status };
    return [200, { session_id: sessionId, status: r.status, amount_usd: usd(row.amount_micro), balance_usd: usd(db.accountById(acct.id).balance_micro) }];
  }

  async function topupReturn(sessionId) {
    if (!stripe.enabled || !sessionId) return pages.message(config, 'Top-up', '<p>Nothing to show here.</p>');
    let r;
    try { r = await stripe.settle(sessionId); } catch { r = { status: 'error' }; }
    if (r.status === 'credited') {
      analytics.ping('topup_credited', { amount_usd: usd(r.row.amount_micro) });
      const checks = Math.round(r.row.amount_micro / config.priceMicro).toLocaleString('en-US');
      return pages.message(config, 'Top-up received', `<p>${pages.h(`$${usd(r.row.amount_micro).toFixed(2)}`)} (${checks} checks) was added to your balance. Check it with <code>GET /v1/account</code>.</p>`);
    }
    return pages.message(config, 'Top-up pending', '<p>The payment has not cleared yet. Your balance is credited automatically once it does; reading <code>GET /v1/account</code> also checks.</p>');
  }

  /** Stripe's events. Any answer but a 2xx makes Stripe send the event again later. */
  async function stripeWebhook(req) {
    if (!stripe.webhookEnabled) throw new HttpError(503, 'webhook_off', 'The payment webhook is not switched on.');
    const raw = await readRaw(req, WEBHOOK_MAX_BODY);
    if (!signedByStripe(raw, req.headers['stripe-signature'], config.stripeWebhookSecret)) {
      throw new HttpError(400, 'invalid_signature', 'This event is not signed by Stripe for this endpoint.');
    }
    const event = JSON.parse(raw.toString('utf8'));
    const outcome = stripe.handleEvent(event);
    if (outcome !== 'ignored') console.log(`stripe ${event.type} ${event.data.object.id}: ${outcome}`);
    return [200, { received: true }];
  }

  // ---- dispatch ----------------------------------------------------------------------------

  const API = {
    'POST /v1/keys': createKey,
    'GET /v1/account': account,
    'GET /v1/verify': verifyPaid,
    'POST /v1/verify': verifyPaid,
    'GET /v1/verify/contact': verifyContact,
    'POST /v1/verify/contact': verifyContact,
    'POST /v1/topup': topup,
    'POST /v1/try': tryCheck,
  };

  return async function handle(req, res) {
    const started = Date.now();
    const url = new URL(req.url, 'http://local');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const send = (status, body, type, headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      res.end(body);
      if (path.startsWith('/v1')) console.log(`${req.method} ${path} ${status} ${Date.now() - started}ms`);
    };
    const json = (status, body, headers = {}) => send(status, `${JSON.stringify(body, null, 2)}\n`, 'application/json; charset=utf-8', headers);

    try {
      if (path.startsWith('/v1')) {
        const cors = {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Expose-Headers': 'X-Cost-Usd, X-Balance-Usd',
        };
        if (req.method === 'OPTIONS') return send(204, '', 'text/plain', cors);
        // Before the body is parsed: the signature covers the exact bytes sent.
        if (req.method === 'POST' && path === WEBHOOK_PATH) return json(...(await stripeWebhook(req)));
        const params = { ...Object.fromEntries(url.searchParams), ...(await readBody(req)) };
        const route = API[`${req.method} ${path}`];
        if (route) {
          const [status, body, headers = {}] = await route(req, params);
          return json(status, body, { ...cors, ...headers });
        }
        const topupMatch = /^\/v1\/topup\/([A-Za-z0-9_]+)$/.exec(path);
        if (req.method === 'GET' && topupMatch) {
          const [status, body] = await topupStatus(req, topupMatch[1]);
          return json(status, body, cors);
        }
        const known = Object.keys(API).some((k) => k.endsWith(` ${path}`));
        throw known
          ? new HttpError(405, 'method_not_allowed', `${req.method} is not supported on ${path}.`)
          : new HttpError(404, 'not_found', `No endpoint at ${path}. See ${config.baseUrl}/docs`);
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed\n', 'text/plain');
      switch (path) {
        case '/': return send(200, pages.home(config), 'text/html; charset=utf-8', { 'Cache-Control': 'public, max-age=300' });
        case '/docs': return send(200, pages.docs(config), 'text/html; charset=utf-8', { 'Cache-Control': 'public, max-age=300' });
        case '/pricing': return send(200, pages.pricing(config), 'text/html; charset=utf-8', { 'Cache-Control': 'public, max-age=300' });
        case '/terms': return send(200, pages.terms(config), 'text/html; charset=utf-8', { 'Cache-Control': 'public, max-age=300' });
        case '/privacy': return send(200, pages.privacy(config), 'text/html; charset=utf-8', { 'Cache-Control': 'public, max-age=300' });
        case '/llms.txt': return send(200, pages.llms(config), 'text/plain; charset=utf-8', { 'Cache-Control': 'public, max-age=300' });
        case '/openapi.json': return send(200, JSON.stringify(pages.openapi(config), null, 2), 'application/json; charset=utf-8', { 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' });
        case '/robots.txt': return send(200, `User-agent: *\nAllow: /\nSitemap: ${config.baseUrl}/sitemap.xml\n`, 'text/plain');
        case '/sitemap.xml': return send(200, pages.sitemap(config), 'application/xml');
        case '/health': return json(200, { ok: true });
        case '/topup/return': return send(200, await topupReturn(url.searchParams.get('session_id')), 'text/html; charset=utf-8');
        default: return send(404, pages.message(config, 'Not found', '<p>No page here. <a href="/">Home</a> · <a href="/docs">Docs</a></p>'), 'text/html; charset=utf-8');
      }
    } catch (err) {
      if (err instanceof HttpError) {
        const headers = err.extra.retry_after ? { 'Retry-After': String(err.extra.retry_after) } : {};
        return json(err.status, { error: err.code, message: err.message, ...err.extra }, { 'Access-Control-Allow-Origin': '*', ...headers });
      }
      console.error(err);
      return json(500, { error: 'internal_error', message: 'Something went wrong on our side. Nothing was charged.' });
    }
  };
}
