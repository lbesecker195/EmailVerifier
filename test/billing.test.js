import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createStripe } from '../src/billing.js';
import { createVerifier } from '../src/verify.js';
import { baseConfig, fakeResolver } from './helpers.js';

/** A Stripe stand-in: records every request; sessions are paid by calling pay(id, quantity). */
function fakeStripe() {
  const sessions = new Map();
  const calls = [];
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
    const m = /^checkout\/sessions\/(.+)$/.exec(path);
    if (method === 'GET' && m && sessions.has(decodeURIComponent(m[1]))) return reply(200, sessions.get(decodeURIComponent(m[1])));
    return reply(404, { error: { message: 'No such session' } });
  }
  return {
    fetchImpl, calls, sessions,
    pay(id, quantity) {
      const s = sessions.get(id);
      if (quantity) s.amount_subtotal = quantity * s.unit;
      s.payment_status = 'paid';
      s.status = 'complete';
    },
  };
}

async function setup() {
  const config = baseConfig({ stripeSecretKey: 'sk_test_fake', keysPerIpPerHour: 1000, smtpProbe: false });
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
  return { config, db, fake, stripe, server, call, close: () => { server.close(); db.close(); } };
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
