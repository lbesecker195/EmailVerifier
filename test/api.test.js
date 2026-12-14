import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { createVerifier } from '../src/verify.js';
import { createApp } from '../src/app.js';
import { createStripe } from '../src/billing.js';
import { fakeSmtp, fakeResolver, baseConfig } from './helpers.js';

let smtp, server, base, db, config;
const noAnalytics = { enabled: false, ping: () => false };

// acme.test rejects unknown users; catchall.test accepts everything; blocked.test refuses us.
const MAILBOXES = new Set(['jane.doe@acme.test', 'info@acme.test']);

before(async () => {
  smtp = await fakeSmtp({
    rcpt: (a) => {
      const domain = a.split('@')[1];
      if (domain === 'catchall.test') return '250 2.1.5 OK';
      if (domain === 'blocked.test') return '550 5.7.1 Client host blocked using Spamhaus';
      if (domain === 'grey.test') return '451 4.7.1 Greylisted, please try again later';
      return MAILBOXES.has(a) ? '250 2.1.5 OK' : '550 5.1.1 User unknown';
    },
  });
  const mx = [{ exchange: '127.0.0.1', priority: 10 }];
  const resolver = fakeResolver({
    'acme.test': mx, 'catchall.test': mx, 'blocked.test': mx, 'grey.test': mx,
    'nomail.test': [{ exchange: '.', priority: 0 }],
    'bare.test': 'nodata',
    'broken.test': 'servfail',
  });
  config = baseConfig({ smtpPort: smtp.port, perKeyPerMinute: 1000, keysPerIpPerHour: 1000 });
  db = openDb(':memory:');
  const verifier = createVerifier({ config, db, resolver });
  const app = createApp({ config, db, verifier, stripe: createStripe({ config, db }), analytics: noAnalytics });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => { server.close(); await smtp.close(); db.close(); });

async function call(method, path, { key, body } = {}) {
  const headers = {};
  if (key) headers['X-Api-Key'] = key;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

let n = 0;
async function newKey() {
  const r = await call('POST', '/v1/keys', { body: { email: `user${++n}@example.com` } });
  assert.equal(r.status, 201);
  return r.data.api_key;
}

test('a key is created once, starts with credit, and the account probe tells valid from invalid', async () => {
  const r = await call('POST', '/v1/keys', { body: { email: 'owner@example.com' } });
  assert.equal(r.status, 201);
  assert.match(r.data.api_key, /^ev_[A-Za-z0-9_-]{32}$/);
  assert.equal(r.data.balance_usd, 0.1);

  const again = await call('POST', '/v1/keys', { body: { email: 'OWNER@example.com' } });
  assert.equal(again.status, 201);
  assert.equal(again.data.balance_usd, 0, 'starting credit is once per email');

  const ok = await call('GET', '/v1/account', { key: r.data.api_key });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.balance_usd, 0.1);
  assert.equal(ok.data.prices.verify_usd, 0.00001);

  const bad = await call('GET', '/v1/account', { key: 'ev_not_a_real_key' });
  assert.equal(bad.status, 401);
  assert.equal(bad.data.error, 'invalid_api_key');
  assert.equal((await call('GET', '/v1/account')).data.error, 'missing_api_key');
  assert.equal((await call('POST', '/v1/keys', { body: { email: 'nope' } })).status, 400);
});

test('the paid check charges $0.00001 per verdict and reports it', async () => {
  const key = await newKey();
  const r = await call('GET', '/v1/verify?email=Jane.Doe@acme.test', { key });
  assert.equal(r.status, 200);
  assert.equal(r.data.email, 'jane.doe@acme.test');
  assert.equal(r.data.result, 'deliverable');
  assert.equal(r.data.deliverable, true);
  assert.equal(r.data.reason, 'mailbox_exists');
  assert.equal(r.data.checks.catch_all, false);
  assert.equal(r.data.cost_usd, 0.00001);
  assert.equal(r.data.balance_usd, 0.09999);
  assert.equal(r.headers.get('x-cost-usd'), '0.00001');

  const dead = await call('POST', '/v1/verify', { key, body: { email: 'nobody@acme.test' } });
  assert.equal(dead.data.result, 'undeliverable');
  assert.equal(dead.data.reason, 'mailbox_not_found');
  assert.equal(dead.data.balance_usd, 0.09998);

  const role = await call('GET', '/v1/verify?email=info@acme.test', { key });
  assert.equal(role.data.checks.role_account, true);

  const cached = await call('GET', '/v1/verify?email=jane.doe@acme.test', { key });
  assert.equal(cached.data.cached, true);
  assert.equal(cached.data.cost_usd, 0.00001);
});

test('catch-all, blocked, greylisted, no-mail and bad-syntax answers', async () => {
  const key = await newKey();
  const v = async (email) => (await call('GET', `/v1/verify?email=${encodeURIComponent(email)}`, { key })).data;

  const ca = await v('anyone@catchall.test');
  assert.equal(ca.result, 'accept_all');
  assert.equal(ca.deliverable, null);
  const ca2 = await v('someone.else@catchall.test');
  assert.equal(ca2.result, 'accept_all', 'a known catch-all domain is not probed again');

  const blocked = await v('jane@blocked.test');
  assert.equal(blocked.result, 'unknown');
  assert.equal(blocked.reason, 'smtp_blocked');
  assert.equal(blocked.cost_usd, 0, 'unknown is free');

  const grey = await v('jane@grey.test');
  assert.equal(grey.result, 'unknown');
  assert.equal(grey.reason, 'greylisted');

  assert.equal((await v('a@nomail.test')).reason, 'domain_accepts_no_mail');
  assert.equal((await v('a@bare.test')).reason, 'no_mx_records');
  assert.equal((await v('a@broken.test')).reason, 'dns_error');
  const typo = await v('jane@gmial.com');
  assert.equal(typo.reason, 'domain_not_found');
  assert.equal(typo.did_you_mean, 'jane@gmail.com');

  const syntax = await v('not an email');
  assert.equal(syntax.result, 'undeliverable');
  assert.equal(syntax.reason, 'invalid_syntax');
  assert.equal(syntax.cost_usd, 0.00001);

  assert.equal((await call('GET', '/v1/verify', { key })).data.error, 'missing_email');
});

test('the contact check is free, adds name and company signals, and is kept', async () => {
  const key = await newKey();
  const r = await call('POST', '/v1/verify/contact', { key, body: { email: 'jane.doe@acme.test', first_name: 'Jane', last_name: 'Doe', company: 'Acme Inc' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.result, 'deliverable');
  assert.equal(r.data.cost_usd, 0);
  assert.equal(r.data.balance_usd, 0.1);
  assert.deepEqual(r.data.contact, { first_name: 'Jane', last_name: 'Doe', company: 'Acme Inc', name_match: true, name_pattern: '{first}.{last}', company_match: true });

  const row = db.raw.prepare('SELECT * FROM contacts WHERE email = ?').get('jane.doe@acme.test');
  assert.equal(row.first_name, 'Jane');
  assert.equal(row.company, 'Acme Inc');

  const missing = await call('POST', '/v1/verify/contact', { key, body: { email: 'jane.doe@acme.test', first_name: 'Jane' } });
  assert.equal(missing.status, 400);
  assert.deepEqual(missing.data.missing, ['last_name', 'company']);

  const viaGet = await call('GET', '/v1/verify/contact?email=jane.doe@acme.test&first_name=Jane&last_name=Doe&company=Globex', { key });
  assert.equal(viaGet.data.contact.company_match, false);
  const acct = await call('GET', '/v1/account', { key });
  assert.equal(acct.data.calls_free, 2);
  assert.equal(acct.data.calls_paid, 0);
});

test('an empty balance answers 402 and nothing is checked', async () => {
  const r = await call('POST', '/v1/keys', { body: { email: 'user1@example.com' } }); // already granted
  assert.equal(r.data.balance_usd, 0);
  const paid = await call('GET', '/v1/verify?email=jane.doe@acme.test', { key: r.data.api_key });
  assert.equal(paid.status, 402);
  assert.equal(paid.data.error, 'insufficient_balance');
  assert.match(paid.data.topup_url, /pricing#top-up$/);
  const free = await call('POST', '/v1/verify/contact', { key: r.data.api_key, body: { email: 'jane.doe@acme.test', first_name: 'Jane', last_name: 'Doe', company: 'Acme' } });
  assert.equal(free.status, 200, 'the free endpoint works at $0');
});

test('top-ups explain themselves when Stripe is not configured', async () => {
  const key = await newKey();
  const r = await call('POST', '/v1/topup', { key, body: { amount_usd: 10 } });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'topups_unavailable');
});

test('pages, llms.txt and the OpenAPI spec are served', async () => {
  for (const p of ['/', '/docs', '/pricing', '/terms', '/privacy']) {
    const r = await call('GET', p);
    assert.equal(r.status, 200, p);
    assert.match(r.data, /<title>/);
  }
  assert.match((await call('GET', '/llms.txt')).data, /\/v1\/verify\/contact/);
  const spec = (await call('GET', '/openapi.json')).data;
  assert.equal(spec.openapi, '3.1.0');
  assert.ok(spec.paths['/v1/verify'].get);
  assert.equal((await call('GET', '/v1/nope')).status, 404);
  assert.equal((await call('DELETE', '/v1/verify')).status, 405);
  assert.equal((await call('GET', '/nope')).status, 404);
});

test('key creation and verify calls are rate limited', async () => {
  const cfg = baseConfig({ keysPerIpPerHour: 2, perKeyPerMinute: 2, smtpProbe: false });
  const d = openDb(':memory:');
  const app = createApp({ config: cfg, db: d, verifier: createVerifier({ config: cfg, db: d, resolver: fakeResolver({ 'acme.test': [{ exchange: 'x', priority: 1 }] }) }), stripe: createStripe({ config: cfg, db: d }), analytics: noAnalytics });
  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const mk = (i) => fetch(`${url}/v1/keys`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `k${i}@example.com` }) });
    const first = await (await mk(1)).json();
    assert.equal((await mk(2)).status, 201);
    const third = await mk(3);
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get('retry-after')) > 0);
    const v = () => fetch(`${url}/v1/verify?email=a@acme.test`, { headers: { 'X-Api-Key': first.api_key } });
    const a = await (await v()).json();
    assert.equal(a.result, 'unknown');
    assert.equal(a.reason, 'smtp_probe_disabled');
    assert.equal((await v()).status, 200);
    const over = await v();
    assert.equal(over.status, 429);
    assert.match((await over.json()).message, /Over 2 requests/);

    // An account with its own limit is held to that one, from the next request on.
    const mine = () => fetch(`${url}/v1/account`, { headers: { 'X-Api-Key': first.api_key } }).then((r) => r.json());
    assert.equal((await mine()).requests_per_minute, 2);
    const [{ id }] = d.accountsByEmail('k1@example.com');
    assert.ok(d.setPerMinute(id, 4));
    assert.equal((await mine()).requests_per_minute, 4);
    assert.equal((await v()).status, 200);
    assert.equal((await v()).status, 200);
    assert.equal((await v()).status, 429);
    d.setPerMinute(id, null);
    assert.equal((await mine()).requests_per_minute, 2);
  } finally { srv.close(); d.close(); }
});

test('an older database gains the rate limit column, and the limit command sets it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-limit-'));
  const file = path.join(dir, 'verifier.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_prefix TEXT NOT NULL,
      balance_micro INTEGER NOT NULL DEFAULT 0, calls_paid INTEGER NOT NULL DEFAULT 0, calls_free INTEGER NOT NULL DEFAULT 0, created_ip TEXT, created_at TEXT NOT NULL);
      INSERT INTO accounts (email, key_hash, key_prefix, balance_micro, created_at) VALUES
      ('one@acme.test', 'h1', 'ev_1', 100000, '2026-12-10'), ('two@acme.test', 'h2', 'ev_2', 5, '2026-12-10'), ('two@acme.test', 'h3', 'ev_3', 7, '2026-12-11')`);
    old.close();
    const run = (...args) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/limit.js', ...args], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
    assert.match(run('One@acme.test', '10000').stdout, /one@acme\.test {2}10000 a minute/);
    assert.match(run().stdout, /own limit: 1\n {2}1 {2}one@acme\.test/);
    const shared = run('two@acme.test', '500');
    assert.equal(shared.status, 1);
    assert.match(shared.stderr, /2 accounts\. Use the id/);
    assert.equal(run('3', '500').status, 0);
    for (const bad of [['1'], ['1', '0'], ['1', '-5'], ['1', '1.5'], ['1', 'lots'], ['99', '10'], ['nobody@acme.test', '10']]) assert.equal(run(...bad).status, 1, bad.join(' '));
    const d = openDb(file);
    assert.deepEqual([1, 2, 3].map((id) => d.accountById(id).per_minute), [10000, null, 500]);
    assert.deepEqual([1, 2, 3].map((id) => d.accountById(id).balance_micro), [100000, 5, 7]);
    d.close();
    assert.match(run('1', 'default').stdout, /default \(1000 a minute\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('only accounts and payments wait for the disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-sync-'));
  const d = openDb(path.join(dir, 'verifier.db'));
  try {
    const level = () => d.raw.prepare('PRAGMA synchronous').get().synchronous; // 1 NORMAL, 2 FULL
    let during = null;
    d.raw.function('sync_level', () => { during = level(); return 1; });
    d.raw.exec('CREATE TEMP TRIGGER seen AFTER INSERT ON main.ledger BEGIN SELECT sync_level(); END');
    assert.equal(level(), 1);
    const account = { email: 'a@acme.test', keyHash: 'h', keyPrefix: 'p', startingCredit: 5, ip: '' };
    const { id } = d.createAccount(account);
    assert.equal(during, 2);
    assert.equal(level(), 1);
    assert.throws(() => d.createAccount(account)); // the same key twice
    assert.equal(level(), 1);
    during = null;
    d.createTopup('cs_1', id, 100);
    assert.equal(d.creditTopup('cs_1', 100), true);
    assert.equal(during, 2);
    assert.equal(level(), 1);
    assert.equal(d.accountById(id).balance_micro, 105);
  } finally { d.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
