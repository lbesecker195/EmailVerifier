import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createVerifier } from '../src/verify.js';
import { catchAllFrom, classifyRcpt, parseReply, strangerAt } from '../src/smtp.js';
import { fakeSmtp, fakeResolver, baseConfig } from './helpers.js';

const JANE = 'jane@acme.test';

/** A verifier whose only mail server is a fake one, for acme.test. */
async function withServer(smtpOptions, fn, overrides = {}) {
  const smtp = await fakeSmtp(smtpOptions);
  const db = openDb(':memory:');
  const config = baseConfig({ smtpPort: smtp.port, smtpTimeoutMs: 300, ...overrides });
  const resolver = fakeResolver({ 'acme.test': [{ exchange: '127.0.0.1', priority: 10 }] });
  try {
    await fn({ smtp, db, config, verifier: createVerifier({ config, db, resolver }) });
  } finally { await smtp.close(); db.close(); }
}

test('only a real refusal of a made-up address clears a domain of being a catch-all', () => {
  assert.equal(catchAllFrom({ code: 250, text: 'OK' }), true);
  assert.equal(catchAllFrom({ code: 550, text: '5.1.1 User unknown' }), false);
  assert.equal(catchAllFrom({ code: 550, text: '5.4.1 Recipient address rejected: Access denied' }), false);
  assert.equal(catchAllFrom({ code: 451, text: 'Greylisted, try again later' }), null);
  assert.equal(catchAllFrom({ code: 550, text: '5.7.1 Too many recipients' }), null);
  assert.equal(catchAllFrom({ code: 0, text: 'timeout' }), null);
});

test('a final "no such user" passed on as a 4xx by a mail gateway counts as one', () => {
  const said = (inner) => parseReply([`450 4.1.1 <x@acme.test>: Recipient address rejected: unverified address: host mx.test[192.0.2.1] said: ${inner}`]);
  const gone = said('550-5.1.1 The email account that you tried to reach does not exist.');
  assert.deepEqual(classifyRcpt(gone), { verdict: 'missing', reason: 'mailbox_not_found' });
  assert.equal(catchAllFrom(gone), false);
  for (const other of [said('550 5.7.1 Client host blocked using Spamhaus'), said('451 4.3.0 Try later'),
    parseReply(['450 4.1.1 <x@acme.test>: Recipient address rejected: unverified address: Address verification in progress'])]) {
    assert.equal(classifyRcpt(other).verdict, 'temporary');
    assert.equal(catchAllFrom(other), null);
  }
});

test('the made-up address is the same every time for a domain', () => {
  assert.equal(strangerAt('acme.test'), strangerAt('acme.test'));
  assert.notEqual(strangerAt('acme.test').split('@')[0], strangerAt('globex.test').split('@')[0]);
});

for (const [name, reply] of [['says try later', '451 4.7.1 Try again later'], ['stalls', null], ['hangs up', 'hangup']]) {
  test(`an accepted mailbox is not called deliverable when the server ${name} on the made-up one`, async () => {
    await withServer({ rcpt: (a) => (a === JANE ? '250 OK' : reply) }, async ({ verifier, db }) => {
      const r = await verifier.verify(JANE);
      assert.equal(r.result, 'unknown');
      assert.equal(r.deliverable, null);
      assert.equal(r.reason, 'catch_all_unclear');
      assert.equal(db.domainCatchAll('acme.test'), null, 'nothing is remembered about the domain');
      assert.equal(db.cachedResult(JANE), null);
    });
  });
}

test('a server that takes one recipient per connection still gets a verdict', async () => {
  let inThisConnection = 0;
  const rcpt = (a) => (++inThisConnection > 1 ? '452 4.5.3 Too many recipients' : a === JANE ? '250 OK' : '550 5.1.1 User unknown');
  await withServer({ rcpt, onConnect: () => { inThisConnection = 0; } }, async ({ verifier }) => {
    const r = await verifier.verify(JANE);
    assert.equal(r.result, 'deliverable');
    assert.equal(r.checks.catch_all, false);
  });
});

test('a 4xx before the recipient step is temporary, a 5xx is a block', async () => {
  await withServer({ greeting: '421 4.3.2 Try again later' }, async ({ verifier }) => {
    assert.equal((await verifier.verify(JANE)).reason, 'temporary_failure');
  });
  await withServer({ mail: '550 5.7.1 Blocked' }, async ({ verifier }) => {
    assert.equal((await verifier.verify(JANE)).reason, 'smtp_blocked');
  });
});
