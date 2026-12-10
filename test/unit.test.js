import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAddress, suggestion } from '../src/address.js';
import { namePattern, companyMatches, domainLabel } from '../src/contact.js';
import { classifyRcpt, parseReply, probe } from '../src/smtp.js';
import { fakeSmtp } from './helpers.js';

test('parseAddress accepts ordinary addresses and normalises case', () => {
  assert.deepEqual(parseAddress(' Jane.Doe+news@Example.COM '), { ok: true, email: 'jane.doe+news@example.com', local: 'jane.doe+news', domain: 'example.com' });
  assert.equal(parseAddress("o'brien@sub.example.co.uk").ok, true);
  assert.equal(parseAddress('jose@bücher.de').domain, 'xn--bcher-kva.de');
});

test('parseAddress refuses what no mail server would take', () => {
  for (const bad of ['', 'plain', '@example.com', 'jane@', 'jane..doe@example.com', '.jane@example.com', 'jane@example',
    'jane@-example.com', 'jane@example.123', 'jane@[127.0.0.1]', '"quoted"@example.com', `${'a'.repeat(65)}@example.com`, 'a b@example.com', 42, null]) {
    assert.equal(parseAddress(bad).ok, false, String(bad));
  }
});

test('suggestion fixes common typos and leaves real domains alone', () => {
  assert.equal(suggestion('jane', 'gmial.com'), 'jane@gmail.com');
  assert.equal(suggestion('jane', 'hotmial.com'), 'jane@hotmail.com');
  assert.equal(suggestion('jane', 'yaho.com'), 'jane@yahoo.com');
  assert.equal(suggestion('jane', 'gmail.com'), null);
  assert.equal(suggestion('jane', 'stripe.com'), null);
});

test('namePattern recognises common corporate formats', () => {
  assert.equal(namePattern('jane.doe', 'Jane', 'Doe'), '{first}.{last}');
  assert.equal(namePattern('jdoe', 'Jane', 'Doe'), '{f}{last}');
  assert.equal(namePattern('jane', 'Jane', 'Doe'), '{first}');
  assert.equal(namePattern('doe.jane', 'Jane', 'Doe'), '{last}.{first}');
  assert.equal(namePattern('janed', 'Jane', 'Doe'), '{first}{l}');
  assert.equal(namePattern('jose.garcia+x', 'José', 'García'), '{first}.{last}');
  assert.equal(namePattern('maryann.smith', 'Mary Ann', 'Smith'), '{first}.{last}');
  assert.equal(namePattern('mary.vanderberg', 'Mary', 'van der Berg'), '{first}.{last}');
  assert.equal(namePattern('sales', 'Jane', 'Doe'), null);
});

test('companyMatches compares a company to the address domain', () => {
  assert.equal(companyMatches('acme.com', 'Acme Inc'), true);
  assert.equal(companyMatches('acmecorp.com', 'Acme Corporation'), true);
  assert.equal(companyMatches('goldmansachs.com', 'Goldman Sachs Group'), true);
  assert.equal(companyMatches('ibm.com', 'International Business Machines'), true);
  assert.equal(companyMatches('mail.acme.co.uk', 'acme.co.uk'), true);
  assert.equal(companyMatches('acme.com', 'https://www.acme.com/about'), true);
  assert.equal(companyMatches('globex.com', 'Acme Inc'), false);
  assert.equal(companyMatches('acme.com', 'Inc'), null);
  assert.equal(domainLabel('foo.bar.com.au'), 'bar');
});

test('parseReply reads multi-line replies and enhanced codes', () => {
  const r = parseReply(['550-5.1.1 The email account that you tried to reach does not exist.', '550 5.1.1 https://support.google.com']);
  assert.equal(r.code, 550);
  assert.equal(r.enhanced, '5.1.1');
});

test('classifyRcpt separates dead mailboxes from refusals of us', () => {
  const c = (code, text) => classifyRcpt(parseReply([`${code} ${text}`])).verdict;
  assert.equal(c(250, '2.1.5 OK'), 'exists');
  assert.equal(c(550, '5.1.1 The email account that you tried to reach does not exist.'), 'missing');
  assert.equal(c(550, '5.5.0 Requested action not taken: mailbox unavailable'), 'missing');
  assert.equal(c(550, '5.4.1 Recipient address rejected: Access denied. AS(201806281)'), 'missing');
  assert.equal(c(550, '5.7.1 Service unavailable, client host blocked using Spamhaus'), 'blocked');
  assert.equal(c(554, 'Client host rejected: blocklisted'), 'blocked');
  assert.equal(c(552, '5.2.2 Mailbox full'), 'full');
  assert.equal(c(450, '4.2.0 Greylisted, try again later'), 'temporary');
  assert.equal(c(550, 'Rejected'), 'blocked');
});

test('probe walks the SMTP conversation and detects a catch-all', async () => {
  const s = await fakeSmtp({ rcpt: () => '250 2.1.5 OK' });
  try {
    const r = await probe({ host: '127.0.0.1', port: s.port, helo: 'probe.test', mailFrom: 'v@probe.test', rcpt: 'jane@acme.test', timeoutMs: 2000 });
    assert.equal(r.stage, 'done');
    assert.equal(r.code, 250);
    assert.equal(r.catchAll, true);
    assert.ok(s.seen.includes('EHLO probe.test'));
    assert.ok(s.seen.includes('MAIL FROM:<v@probe.test>'));
    assert.ok(!s.seen.some((l) => l.startsWith('DATA')), 'never sends DATA');
  } finally { await s.close(); }
});

test('probe reports a real mailbox on a domain that rejects unknown ones', async () => {
  const s = await fakeSmtp({ rcpt: (a) => (a === 'jane@acme.test' ? '250 2.1.5 OK' : '550 5.1.1 User unknown') });
  try {
    const r = await probe({ host: '127.0.0.1', port: s.port, helo: 'probe.test', mailFrom: 'v@probe.test', rcpt: 'jane@acme.test' });
    assert.equal(r.code, 250);
    assert.equal(r.catchAll, false);
  } finally { await s.close(); }
});

test('probe gives up on a silent server and on a closed port', async () => {
  const s = await fakeSmtp({ silentAfterGreeting: true });
  try {
    const r = await probe({ host: '127.0.0.1', port: s.port, helo: 'p', mailFrom: 'v@p.test', rcpt: 'a@b.test', timeoutMs: 300 });
    assert.equal(r.stage, 'ehlo');
    assert.equal(r.code, 0);
  } finally { await s.close(); }
  const closed = await probe({ host: '127.0.0.1', port: 1, helo: 'p', mailFrom: 'v@p.test', rcpt: 'a@b.test', timeoutMs: 1000 });
  assert.equal(closed.stage, 'connect');
});
