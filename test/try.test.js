import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createVerifier } from '../src/verify.js';
import { ipBucket } from '../src/limits.js';
import { baseConfig, fakeResolver } from './helpers.js';

async function setup(overrides = {}) {
  const config = baseConfig({ smtpProbe: false, trustProxy: true, ...overrides });
  const db = openDb(':memory:');
  const verifier = createVerifier({ config, db, resolver: fakeResolver({ 'acme.test': [{ exchange: 'mx.acme.test', priority: 1 }] }) });
  const clock = { now: new Date('2026-12-10T15:00:00Z') };
  const app = createApp({
    config, db, verifier, stripe: { enabled: false }, analytics: { enabled: false, ping: () => false }, clock: () => clock.now,
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const check = async (email, ip) => {
    const headers = { 'Content-Type': 'application/json', ...(ip ? { 'X-Real-IP': ip } : {}) };
    const res = await fetch(`${base}/v1/try`, { method: 'POST', headers, body: JSON.stringify(email === undefined ? {} : { email }) });
    return { status: res.status, data: await res.json() };
  };
  return { db, clock, check, base, close: () => { server.close(); db.close(); } };
}

test('ipBucket counts IPv4 addresses singly and IPv6 by /64', () => {
  assert.equal(ipBucket('203.0.113.7'), '203.0.113.7');
  assert.equal(ipBucket('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(ipBucket('2001:db8:1:2::1'), '2001:db8:1:2::/64');
  assert.equal(ipBucket('2001:0db8:0001:0002:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(ipBucket('2001:db8::5'), '2001:db8:0:0::/64');
  assert.equal(ipBucket('fe80::1%en0'), 'fe80:0:0:0::/64');
  assert.equal(ipBucket('::1'), '0:0:0:0::/64');
});

test('five checks a day per address with no key, then 429 until midnight UTC', async () => {
  const t = await setup();
  try {
    for (let left = 4; left >= 0; left--) {
      const r = await t.check('a@acme.test', '203.0.113.7');
      assert.equal(r.status, 200);
      assert.equal(r.data.email, 'a@acme.test');
      assert.equal(r.data.checks_left_today, left);
      assert.equal(r.data.limit_per_day, 5);
      assert.equal(r.data.resets_at, '2026-12-11T00:00:00Z');
    }
    const over = await t.check('a@acme.test', '203.0.113.7');
    assert.equal(over.status, 429);
    assert.equal(over.data.error, 'daily_limit_reached');
    assert.equal(over.data.checks_left_today, 0);
    assert.match(over.data.message, /5 free checks/);
    assert.equal((await t.check('b@acme.test', '203.0.113.8')).status, 200, 'another address is unaffected');

    t.clock.now = new Date('2026-12-11T00:00:01Z');
    const next = await t.check('a@acme.test', '203.0.113.7');
    assert.equal(next.status, 200, 'the count starts again the next UTC day');
    assert.equal(next.data.checks_left_today, 4);
    const logged = t.db.raw.prepare("SELECT COUNT(*) AS n, SUM(cost_micro) AS cost FROM lookups WHERE endpoint = 'try' AND account_id IS NULL").get();
    assert.deepEqual({ n: logged.n, cost: logged.cost }, { n: 7, cost: 0 });
  } finally { t.close(); }
});

test('one IPv6 /64 shares a single allowance', async () => {
  const t = await setup();
  try {
    for (let i = 1; i <= 5; i++) assert.equal((await t.check('a@acme.test', `2001:db8:1:2::${i}`)).status, 200);
    assert.equal((await t.check('a@acme.test', '2001:db8:1:2:ffff::9')).status, 429);
    assert.equal((await t.check('a@acme.test', '2001:db8:1:3::1')).status, 200, 'the next /64 is separate');
  } finally { t.close(); }
});

test('without a trusted proxy the forwarded address is ignored', async () => {
  const t = await setup({ trustProxy: false });
  try {
    for (let i = 1; i <= 5; i++) assert.equal((await t.check('a@acme.test', `198.51.100.${i}`)).status, 200);
    assert.equal((await t.check('a@acme.test', '198.51.100.99')).status, 429, 'all count against the socket address');
  } finally { t.close(); }
});

test('a malformed or missing address does not use up a check', async () => {
  const t = await setup();
  try {
    const bad = await t.check('not-an-address', '203.0.113.20');
    assert.equal(bad.status, 200);
    assert.equal(bad.data.reason, 'invalid_syntax');
    assert.equal(bad.data.checks_left_today, 5);
    assert.equal((await t.check(undefined, '203.0.113.20')).status, 400);
    assert.equal((await t.check('a@acme.test', '203.0.113.20')).data.checks_left_today, 4);
  } finally { t.close(); }
});

test('the home page carries the check form and the pricing page mentions it', async () => {
  const t = await setup();
  try {
    const home = await (await fetch(`${t.base}/`)).text();
    assert.match(home, /id="check-form"/);
    assert.match(home, /5 free checks a day, no sign-up/);
    assert.match(home, /fetch\('\/v1\/try'/);
    const pricing = await (await fetch(`${t.base}/pricing`)).text();
    assert.match(pricing, /5 checks a day per connection, no key/);
  } finally { t.close(); }
});
