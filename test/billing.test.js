import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createStripe } from '../src/billing.js';
import { createVerifier } from '../src/verify.js';
import { baseConfig, fakeResolver } from './helpers.js';

const WHSEC = 'whsec_test_fake';

/** A Stripe stand-in: records every request; sessions are paid by calling pay(id, quantity). */
function fakeStripe() {
  const sessions = new Map();
  const calls = [];
  const endpoints = [];
  let n = 0;
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  async function fetchImpl(url, { method, body }) {
    const path = new URL(url).pathname.replace('/v1/', '');
    const params = Object.fromEntries(new URLSearchParams(body || ''));
    calls.push({ method, path, params });
    if (method === 'POST' && path === 'checkout/sessions') {
      const id = `cs_test_${++n}`;
      const s = {
        id, url: `https://checkout.stripe.test/${id}`, status: 'open', payment_status: 'unpaid', currency: 'usd',
        amount_subtotal: Number(params['line_items[0][quantity]']) * Number(params['line_items[0][price_data][unit_amount]']),
        unit: Number(params['line_items[0][price_data][unit_amount]']),
        metadata: { app: params['metadata[app]'], account_id: params['metadata[account_id]'] },
      };
      sessions.set(id, s);
      return reply(200, s);
    }
    if (path === 'webhook_endpoints' && method === 'GET') return reply(200, { data: endpoints });
    if (path === 'webhook_endpoints') {
      const events = Object.keys(params).filter((k) => k.startsWith('enabled_events[')).map((k) => params[k]);
      const e = { id: `we_${endpoints.length + 1}`, url: params.url, status: 'enabled', enabled_events: events };
      endpoints.push(e);
      return reply(200, { ...e, secret: WHSEC });
    }
    if (path.startsWith('webhook_endpoints/')) return reply(200, {});
    const m = /^checkout\/sessions\/(.+)$/.exec(path);
    if (method === 'GET' && m && sessions.has(decodeURIComponent(m[1]))) return reply(200, sessions.get(decodeURIComponent(m[1])));
    return reply(404, { error: { message: 'No such session' } });
  }
  return {
    fetchImpl, calls, sessions, endpoints,
    pay(id, quantity) {
      const s = sessions.get(id);
      if (quantity) s.amount_subtotal = quantity * s.unit;
      s.payment_status = 'paid';
      s.status = 'complete';
    },
  };
}

async function setup(extra = {}) {
  const config = baseConfig({ stripeSecretKey: 'sk_test_fake', keysPerIpPerHour: 1000, smtpProbe: false, ...extra });
  const db = openDb(':memory:');
  const fake = fakeStripe();
  const stripe = createStripe({ config, db, fetchImpl: fake.fetchImpl });
  const verifier = createVerifier({ config, db, resolver: fakeResolver({ 'acme.test': [{ exchange: 'mx.acme.test', priority: 1 }] }) });
  const app = createApp({ config, db, verifier, stripe, analytics: { enabled: false, ping: () => false } });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { key, body } = {}) => {
    const headers = { ...(key ? { 'X-Api-Key': key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    try { return { status: res.status, data: JSON.parse(text) }; } catch { return { status: res.status, data: text }; }
  };
  /** Deliver an event the way Stripe does, about the session as it is now. */
  const deliver = async (type, id, { secret = WHSEC, at = Date.now(), tamper = (s) => s } = {}) => {
    const body = JSON.stringify({ id: 'evt_1', type, data: { object: fake.sessions.get(id) } }, null, 2);
    const time = Math.floor(at / 1000);
    const sig = crypto.createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
    const res = await fetch(`${base}/v1/stripe/webhook`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${time},v1=${'0'.repeat(64)},v1=${sig}` }, body: tamper(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const gets = () => fake.calls.filter((c) => c.method === 'GET').length;
  return { config, db, fake, stripe, server, call, deliver, gets, close: () => { server.close(); db.close(); } };
}

test('a top-up is one $5 line item times the quantity, tagged for this app', async () => {
  const t = await setup();
  try {
    const key = (await t.call('POST', '/v1/keys', { body: { email: 'buyer@example.com' } })).data.api_key;
    const r = await t.call('POST', '/v1/topup', { key, body: { amount_usd: 15 } });
    assert.equal(r.status, 201);
    assert.equal(r.data.amount_usd, 15);
    assert.equal(r.data.checks, 1_500_000);
    assert.match(r.data.checkout_url, /^https:\/\/checkout\.stripe\.test\//);
    const p = t.fake.calls.at(-1).params;
    assert.equal(p['line_items[0][price_data][unit_amount]'], '500');
    assert.equal(p['line_items[0][quantity]'], '3');
    assert.equal(p['line_items[0][adjustable_quantity][enabled]'], 'true');
    assert.equal(p['line_items[0][adjustable_quantity][maximum]'], '100');
    assert.equal(p['line_items[0][price_data][product_data][name]'], 'Email Verifier credit: $5 (500,000 checks)');
    assert.equal(p['metadata[app]'], 'email_verifier');
    assert.equal(p['payment_intent_data[metadata][app]'], 'email_verifier');
    assert.equal(p.mode, 'payment');

    const dflt = await t.call('POST', '/v1/topup', { key });
    assert.equal(dflt.data.amount_usd, 5, 'defaults to one $5 step');
  } finally { t.close(); }
});

test('only whole $5 steps from $5 to $500 are accepted', async () => {
  const t = await setup();
  try {
    const key = (await t.call('POST', '/v1/keys', { body: { email: 'steps@example.com' } })).data.api_key;
    for (const bad of [0, 1, 7, 2.5, 5.5, 505, -5, 'ten']) {
      const r = await t.call('POST', '/v1/topup', { key, body: { amount_usd: bad } });
      assert.equal(r.status, 400, String(bad));
      assert.equal(r.data.error, 'invalid_amount');
    }
    for (const ok of [5, 10, 500]) assert.equal((await t.call('POST', '/v1/topup', { key, body: { amount_usd: ok } })).status, 201, String(ok));
    assert.equal((await t.call('POST', '/v1/topup', { body: { amount_usd: 5 } })).status, 401);
  } finally { t.close(); }
});

test('a paid session credits what was paid, exactly once', async () => {
  const t = await setup();
  try {
    const key = (await t.call('POST', '/v1/keys', { body: { email: 'paid@example.com' } })).data.api_key;
    const { session_id: id } = (await t.call('POST', '/v1/topup', { key, body: { amount_usd: 5 } })).data;

    assert.equal((await t.call('GET', `/v1/topup/${id}`, { key })).data.status, 'pending');
    assert.equal((await t.call('GET', '/v1/account', { key })).data.balance_usd, 0.1);

    t.fake.pay(id, 4); // the buyer raised the quantity to 4 on Stripe's page: $20
    const page = await t.call('GET', `/topup/return?session_id=${id}`);
    assert.match(page.data, /\$20\.00 \(2,000,000 checks\) was added/);
    assert.equal((await t.call('GET', '/v1/account', { key })).data.balance_usd, 20.1);

    // Reported again by the return page, the status endpoint and the sweep: still credited once.
    await t.call('GET', `/topup/return?session_id=${id}`);
    assert.equal((await t.call('GET', `/v1/topup/${id}`, { key })).data.status, 'credited');
    await t.stripe.sweep();
    assert.equal((await t.call('GET', '/v1/account', { key })).data.balance_usd, 20.1);
    const ledger = t.db.raw.prepare("SELECT amount_micro FROM ledger WHERE kind = 'topup'").all();
    assert.deepEqual(ledger.map((r) => r.amount_micro), [20_000_000]);
  } finally { t.close(); }
});

test('a buyer who never returns is credited by the sweep, by /v1/account, or before a 402', async () => {
  const t = await setup();
  try {
    // Sweep.
    const k1 = (await t.call('POST', '/v1/keys', { body: { email: 'gone1@example.com' } })).data.api_key;
    const s1 = (await t.call('POST', '/v1/topup', { key: k1, body: { amount_usd: 10 } })).data.session_id;
    t.fake.pay(s1);
    await t.stripe.sweep();
    assert.equal((await t.call('GET', '/v1/account', { key: k1 })).data.balance_usd, 10.1);

    // A key with no credit left (starting credit is once per email) whose payment cleared.
    const k2 = (await t.call('POST', '/v1/keys', { body: { email: 'gone1@example.com' } })).data.api_key;
    assert.equal((await t.call('GET', '/v1/verify?email=a@acme.test', { key: k2 })).status, 402);
    const s2 = (await t.call('POST', '/v1/topup', { key: k2, body: { amount_usd: 5 } })).data.session_id;
    t.fake.pay(s2);
    const v = await t.call('GET', '/v1/verify?email=a@acme.test', { key: k2 });
    assert.equal(v.status, 200, 'credited before refusing with 402');
    assert.equal(v.data.balance_usd, 5);
  } finally { t.close(); }
});

test('a session tagged for another app or another account is never credited', async () => {
  const t = await setup();
  try {
    const key = (await t.call('POST', '/v1/keys', { body: { email: 'tag@example.com' } })).data.api_key;
    const id = (await t.call('POST', '/v1/topup', { key, body: { amount_usd: 5 } })).data.session_id;
    t.fake.sessions.get(id).metadata.app = 'csuitefinder';
    t.fake.pay(id);
    assert.equal((await t.call('GET', `/v1/topup/${id}`, { key })).data.status, 'pending');
    assert.equal((await t.call('GET', '/v1/account', { key })).data.balance_usd, 0.1);

    const other = (await t.call('POST', '/v1/keys', { body: { email: 'other@example.com' } })).data.api_key;
    assert.equal((await t.call('GET', `/v1/topup/${id}`, { key: other })).status, 404, 'a session is visible only to its own key');
  } finally { t.close(); }
});

test('the pricing page sells credit in $5 steps', async () => {
  const t = await setup();
  try {
    const page = (await t.call('GET', '/pricing')).data;
    assert.match(page, /id="buy-form"/);
    assert.match(page, /<option value="5" selected>\$5: 500,000 checks<\/option>/);
    assert.match(page, /<option value="500">\$500: 50,000,000 checks<\/option>/);
    assert.doesNotMatch(page, /value="7"/);
    const spec = (await t.call('GET', '/openapi.json')).data;
    assert.equal(spec.paths['/v1/topup'].post.requestBody.content['application/json'].schema.properties.amount_usd.multipleOf, 5);
  } finally { t.close(); }
});

const COMPLETED = 'checkout.session.completed';
const buy = async (t, email, amount = 5) => {
  const key = (await t.call('POST', '/v1/keys', { body: { email } })).data.api_key;
  const id = (await t.call('POST', '/v1/topup', { key, body: { amount_usd: amount } })).data.session_id;
  return { key, id, balance: async () => (await t.call('GET', '/v1/account', { key })).data.balance_usd };
};

test('a signed event credits what was paid, once, without asking Stripe', async () => {
  const t = await setup({ stripeWebhookSecret: WHSEC });
  try {
    const b = await buy(t, 'hook@example.com');
    t.fake.pay(b.id, 4);
    assert.deepEqual(await t.deliver(COMPLETED, b.id), { status: 200, data: { received: true } });
    assert.equal((await t.deliver(COMPLETED, b.id)).status, 200, 'Stripe may send an event twice');
    assert.equal(await b.balance(), 20.1);
    await t.stripe.sweep();
    assert.match((await t.call('GET', `/topup/return?session_id=${b.id}`)).data, /\$20\.00 \(2,000,000 checks\) was added/);
    assert.equal(t.gets(), 0);
  } finally { t.close(); }
});

test('an event that is unsigned, altered, old or signed with another secret credits nothing', async () => {
  const t = await setup({ stripeWebhookSecret: WHSEC });
  try {
    const b = await buy(t, 'forged@example.com');
    const unpaid = await t.deliver(COMPLETED, b.id, { tamper: (s) => s.replace('"unpaid"', '"paid"') });
    assert.equal(unpaid.status, 400);
    assert.equal(unpaid.data.error, 'invalid_signature');
    t.fake.sessions.get(b.id).payment_status = 'paid';
    assert.equal((await t.deliver(COMPLETED, b.id, { secret: 'whsec_other' })).status, 400);
    assert.equal((await t.deliver(COMPLETED, b.id, { at: Date.now() - 10 * 60_000 })).status, 400);
    assert.equal((await t.call('POST', '/v1/stripe/webhook', { body: { type: COMPLETED } })).status, 400);
    assert.equal(t.db.topup(b.id).status, 'pending');
  } finally { t.close(); }
});

test('other apps on the Stripe account, and sessions unknown here, are acknowledged and left alone', async () => {
  const t = await setup({ stripeWebhookSecret: WHSEC });
  try {
    const b = await buy(t, 'shared@example.com');
    t.fake.pay(b.id);
    t.fake.sessions.get(b.id).metadata.app = 'rnews';
    assert.equal((await t.deliver(COMPLETED, b.id)).status, 200);
    t.fake.sessions.set('cs_unknown', { id: 'cs_unknown', payment_status: 'paid', currency: 'usd', amount_subtotal: 500, metadata: { app: 'email_verifier', account_id: '1' } });
    assert.equal((await t.deliver(COMPLETED, 'cs_unknown')).status, 200);
    assert.equal(t.db.raw.prepare("SELECT COUNT(*) n FROM ledger WHERE kind = 'topup'").get().n, 0);
  } finally { t.close(); }
});

test('a payment that clears later is credited when it clears', async () => {
  const t = await setup({ stripeWebhookSecret: WHSEC });
  try {
    const b = await buy(t, 'bank@example.com');
    t.fake.sessions.get(b.id).status = 'complete';
    await t.deliver(COMPLETED, b.id);
    assert.equal(await b.balance(), 0.1);
    t.fake.pay(b.id);
    await t.deliver('checkout.session.async_payment_succeeded', b.id);
    assert.equal(await b.balance(), 5.1);
  } finally { t.close(); }
});

test('an expired checkout is not asked about again, told by an event or found by the timer', async () => {
  const t = await setup({ stripeWebhookSecret: WHSEC });
  try {
    const told = await buy(t, 'told@example.com');
    t.fake.sessions.get(told.id).status = 'expired';
    await t.deliver('checkout.session.expired', told.id);
    await t.stripe.sweep();
    assert.equal(t.gets(), 0);
    assert.equal((await t.call('GET', `/v1/topup/${told.id}`, { key: told.key })).data.status, 'expired');

    const found = await buy(t, 'found@example.com');
    t.fake.sessions.get(found.id).status = 'expired';
    for (let i = 0; i < 3; i++) await t.stripe.sweep();
    assert.equal(t.gets(), 1);
  } finally { t.close(); }
});

test('with no signing secret the webhook is closed and the timer runs every 10 minutes', async () => {
  const t = await setup();
  try {
    const b = await buy(t, 'closed@example.com');
    t.fake.pay(b.id);
    assert.equal((await t.deliver(COMPLETED, b.id)).status, 503, 'Stripe retries a 503');
    assert.equal(t.db.topup(b.id).status, 'pending');
    assert.equal(t.stripe.sweepMinutes, 10);
  } finally { t.close(); }
});

test('the endpoint is made once, and only its creation tells the secret', async () => {
  const t = await setup();
  try {
    const made = await t.stripe.ensureWebhook();
    assert.equal(made.status, 'created');
    assert.equal(made.secret, WHSEC);
    assert.equal(t.fake.endpoints[0].url, `${t.config.baseUrl}/v1/stripe/webhook`);
    assert.deepEqual(t.fake.endpoints[0].enabled_events, [COMPLETED, 'checkout.session.async_payment_succeeded', 'checkout.session.expired']);
    await assert.rejects(t.stripe.ensureWebhook(), /STRIPE_WEBHOOK_SECRET/);

    const ready = createStripe({ config: { ...t.config, stripeWebhookSecret: WHSEC }, db: t.db, fetchImpl: t.fake.fetchImpl });
    assert.deepEqual(await ready.ensureWebhook(), { status: 'unchanged', id: 'we_1', url: `${t.config.baseUrl}/v1/stripe/webhook` });
    t.fake.endpoints[0].status = 'disabled';
    assert.equal((await ready.ensureWebhook()).status, 'updated');
    assert.equal(t.fake.endpoints.length, 1);
  } finally { t.close(); }
});
