import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createVerifier } from '../src/verify.js';
import { parseList, score } from '../bench/score.js';
import { catchAllFrom, classifyRcpt, parseReply, probe, strangerAt, worthEncrypting } from '../src/smtp.js';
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

/** The same, with a clock the test moves by hand. */
async function withClock(smtpOptions, fn, overrides) {
  let now = 1_000_000;
  const smtp = await fakeSmtp(smtpOptions);
  const db = openDb(':memory:');
  const config = baseConfig({ smtpPort: smtp.port, smtpTimeoutMs: 300, ...overrides });
  const resolver = fakeResolver({ 'acme.test': [{ exchange: '127.0.0.1', priority: 10 }] });
  const verifier = createVerifier({ config, db, resolver, clock: () => now });
  try { await fn({ smtp, db, verifier, later: (s) => { now += s * 1000; } }); } finally { await smtp.close(); db.close(); }
}

test('a greylisted address is retried in the background and the next call gets the verdict', async () => {
  let t = 0;
  const met = {};
  // Turns away each recipient for its first minute, like a greylisting server.
  const rcpt = (a) => {
    met[a] ??= t;
    if (t - met[a] < 60) return '451 4.7.1 Greylisted, try again later';
    return a === JANE ? '250 OK' : '550 5.1.1 User unknown';
  };
  await withClock({ rcpt }, async ({ verifier, db, later }) => {
    const first = await verifier.verify(JANE);
    assert.equal(first.reason, 'greylisted');
    assert.equal(first.retry_after, 120);

    await verifier.runRetries();
    assert.equal(db.pendingRetries(), 1, 'not due yet');

    later(120);
    t = 120;
    await verifier.runRetries();
    const second = await verifier.verify(JANE);
    assert.equal(second.result, 'deliverable', 'the first retry settles it: the made-up address had knocked too');
    assert.equal(second.cached, true, 'answered without asking again');
    assert.equal(second.retry_after, null);
    assert.equal(db.pendingRetries(), 0);
  });
});

test('retries stop after the last delay, and a repeat call does not push them back', async () => {
  await withClock({ rcpt: () => '451 4.3.0 Try again later' }, async ({ verifier, db, smtp, later }) => {
    assert.equal((await verifier.verify(JANE)).retry_after, 120);
    later(30);
    assert.equal((await verifier.verify(JANE)).retry_after, 90);
    const asked = () => smtp.seen.filter((l) => l === `RCPT TO:<${JANE}>`).length;
    const before = asked();
    for (const s of [90, 600, 1800, 9999]) { later(s); await verifier.runRetries(); }
    assert.equal(asked() - before, 3);
    assert.equal(db.pendingRetries(), 0);
  });
});

test('a verdict from a caller cancels the retry, and refusals are never retried', async () => {
  let busy = true;
  await withClock({ rcpt: (a) => (busy ? '451 Try later' : a === JANE ? '250 OK' : '550 5.1.1 User unknown') }, async ({ verifier, db }) => {
    await verifier.verify(JANE);
    assert.equal(db.pendingRetries(), 1);
    busy = false;
    assert.equal((await verifier.verify(JANE)).result, 'deliverable');
    assert.equal(db.pendingRetries(), 0);
  });
  await withClock({ rcpt: () => '550 5.7.1 Client host blocked using Spamhaus' }, async ({ verifier, db }) => {
    assert.equal((await verifier.verify(JANE)).retry_after, null);
    assert.equal(db.pendingRetries(), 0);
  });
  await withClock({ rcpt: () => '451 Try later' }, async ({ verifier, db }) => {
    assert.equal((await verifier.verify(JANE)).retry_after, null);
    assert.equal(db.pendingRetries(), 0);
  }, { retryDelaysSec: [] });
});

const PIPELINING = ['250-mx.test hello', '250-PIPELINING', '250 8BITMIME'];
const onlyJane = (a) => (a === JANE ? '250 2.1.5 OK' : '550 5.1.1 User unknown');

test('MAIL and RCPT travel together when the server offers PIPELINING, and only then', async () => {
  for (const [ehlo, together] of [[PIPELINING, true], [undefined, false]]) {
    const packets = [];
    await withServer({ ...(ehlo && { ehlo }), rcpt: onlyJane, onPacket: (p) => packets.push(p) }, async ({ verifier }) => {
      const r = await verifier.verify(JANE);
      assert.equal(r.result, 'deliverable');
      assert.equal(r.checks.smtp_code, 250);
      assert.equal(packets.some((p) => p.includes('MAIL FROM') && p.includes(`RCPT TO:<${JANE}>`)), together);
      assert.ok(!packets.some((p) => p.includes('MAIL FROM') && p.includes(strangerAt('acme.test'))), 'the made-up address waits for the answer');
    });
  }
});

test('pipelined refusals are read in the right order', async () => {
  await withServer({ ehlo: PIPELINING, rcpt: onlyJane }, async ({ verifier }) => {
    const r = await verifier.verify('nobody@acme.test');
    assert.equal(r.reason, 'mailbox_not_found');
  });
  await withServer({ ehlo: PIPELINING, mail: '550 5.7.1 Sender refused', rcpt: () => '503 5.5.1 Need MAIL' }, async ({ verifier }) => {
    const r = await verifier.verify(JANE);
    assert.equal(r.reason, 'smtp_blocked');
    assert.equal(r.checks.smtp_code, 550);
  });
});

test('a domain that refused a made-up address is not asked about one again', async () => {
  const jo = 'jo@acme.test';
  await withServer({ rcpt: (a) => (a === JANE || a === jo ? '250 OK' : '550 5.1.1 User unknown') }, async ({ verifier, smtp }) => {
    await verifier.verify(JANE);
    const r = await verifier.verify(jo);
    assert.equal(r.result, 'deliverable');
    assert.equal(r.checks.catch_all, false);
    assert.equal(smtp.seen.filter((l) => l.includes(strangerAt('acme.test'))).length, 1);
  });
});

test('a host that never answers is given up on after the connect timeout', async () => {
  const started = Date.now();
  // 192.0.2.1 is reserved for documentation: nothing is there to answer.
  const r = await probe({ host: '192.0.2.1', helo: 'p.test', mailFrom: 'v@p.test', rcpt: JANE, timeoutMs: 5000, connectTimeoutMs: 100 });
  assert.equal(r.stage, 'connect');
  assert.ok(Date.now() - started < 1500);
});

test('every SMTP conversation is recorded with the reply, the time and the verdict', async () => {
  let busy = true;
  const rcpt = (a) => (busy ? '451 4.7.1 Greylisted' : onlyJane(a));
  await withClock({ rcpt }, async ({ verifier, db, later }) => {
    await verifier.verify(JANE);
    busy = false;
    later(120);
    await verifier.runRetries();
    const rows = db.raw.prepare('SELECT * FROM probes ORDER BY id').all();
    assert.deepEqual(rows.map((r) => [r.email, r.source, r.stage, r.code, r.result, r.reason, r.catch_all]), [
      [JANE, 'live', 'done', 451, 'unknown', 'greylisted', null],
      [JANE, 'retry', 'done', 250, 'deliverable', 'mailbox_exists', 0],
    ]);
    assert.match(rows[0].reply, /Greylisted/);
    assert.ok(rows.every((r) => Number.isInteger(r.ms) && r.ms >= 0 && r.mx_host === '127.0.0.1'));
    await verifier.verify(JANE);
    assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM probes').get().n, 2, 'a cached answer holds no conversation');
  });
});

test('the accuracy test counts not knowing as undecided, and a false answer as wrong', () => {
  assert.equal(score('deliverable', 'deliverable'), 'right');
  assert.equal(score('accept_all', 'accept_all'), 'right');
  assert.equal(score('deliverable', 'accept_all'), 'undecided');
  assert.equal(score('undeliverable', 'unknown'), 'undecided');
  assert.equal(score('undeliverable', 'deliverable'), 'wrong');
  assert.equal(score('accept_all', 'deliverable'), 'wrong');
  const list = parseList('# note\n\njane@acme.test,deliverable\n*@acme.test, undeliverable\n');
  assert.equal(list.length, 2);
  assert.match(list[1].email, /^no\.such\.person\.[0-9a-f]{8}@acme\.test$/);
  assert.throws(() => parseList('jane@acme.test,maybe'));
});

const OFFERS_TLS = ['250-mx.test hello', '250-STARTTLS', '250 8BITMIME'];

test('a check is not encrypted unless asked to be, even when the server offers it', async () => {
  for (const [smtpTls, tries] of [['needed', 0], ['always', 1]]) {
    await withServer({ ehlo: OFFERS_TLS, rcpt: onlyJane }, async ({ verifier, smtp }) => {
      assert.equal((await verifier.verify(JANE)).result, 'deliverable');
      assert.equal(smtp.seen.filter((l) => l === 'STARTTLS').length, tries);
    }, { smtpTls });
  }
});

test('only a refusal that encryption might change is worth a second, encrypted try', () => {
  const plain = { tls: false, canEncrypt: true, stage: 'done' };
  const reply = (line, more) => ({ ...plain, ...parseReply([line]), ...more });
  assert.equal(worthEncrypting(reply('530 5.7.0 Must issue a STARTTLS command first', { stage: 'mail' })), true);
  assert.equal(worthEncrypting(reply('451 4.7.1 Encryption required for this recipient')), true);
  assert.equal(worthEncrypting({ ...plain, stage: 'rcpt', code: 0, text: 'connection closed' }), true);
  assert.equal(worthEncrypting(reply('250 2.1.5 OK')), false);
  assert.equal(worthEncrypting(reply('550 5.1.1 User unknown')), false);
  assert.equal(worthEncrypting(reply('550 5.7.1 Client host blocked')), false);
  assert.equal(worthEncrypting(reply('451 4.7.1 Greylisted, try again later')), false);
  assert.equal(worthEncrypting({ ...plain, stage: 'mail', code: 0, text: 'timeout' }), false);
  assert.equal(worthEncrypting(reply('530 5.7.0 Must issue STARTTLS', { stage: 'mail', canEncrypt: false })), false);
  assert.equal(worthEncrypting(reply('550 5.7.1 Refused', { tls: true })), false);
});

test('a server that insists on encryption gets it, and is remembered', async () => {
  const asked = [];
  // Stands in for the SMTP conversation: refuses any that is not encrypted.
  const probe = async ({ rcpt, encrypt }) => {
    asked.push(encrypt ? 'encrypted' : 'plain');
    if (!encrypt) return { stage: 'mail', tls: false, canEncrypt: true, ...parseReply(['530 5.7.0 Must issue a STARTTLS command first']) };
    return { stage: 'done', tls: true, canEncrypt: true, catchAll: rcpt.startsWith('j') ? false : null, ...parseReply([onlyJane(rcpt)]) };
  };
  const db = openDb(':memory:');
  const resolver = fakeResolver({ 'acme.test': [{ exchange: 'mx.acme.test', priority: 10 }] });
  try {
    const verifier = createVerifier({ config: baseConfig(), db, resolver, probe });
    assert.equal((await verifier.verify(JANE)).result, 'deliverable');
    assert.equal((await verifier.verify('nobody@acme.test')).result, 'undeliverable');
    assert.deepEqual(asked, ['plain', 'encrypted', 'encrypted']);
    assert.deepEqual(db.raw.prepare('SELECT tls FROM probes ORDER BY id').all().map((r) => r.tls), [0, 1, 1]);
  } finally { db.close(); }
});

test('a server that refuses us either way is not remembered, and an encrypted failure keeps the first answer', async () => {
  const run = async (encryptedReply) => {
    const asked = [];
    const probe = async ({ encrypt }) => {
      asked.push(encrypt);
      return encrypt ? { tls: true, canEncrypt: true, ...encryptedReply }
        : { stage: 'done', tls: false, canEncrypt: true, catchAll: null, ...parseReply(['550 5.7.1 TLS required']) };
    };
    const db = openDb(':memory:');
    const resolver = fakeResolver({ 'acme.test': [{ exchange: 'mx.acme.test', priority: 10 }] });
    const verifier = createVerifier({ config: baseConfig(), db, resolver, probe });
    const reasons = [(await verifier.verify(JANE)).reason, (await verifier.verify('jo@acme.test')).reason];
    db.close();
    assert.deepEqual(asked, [false, true, false, true]);
    return reasons;
  };
  assert.deepEqual(await run({ stage: 'done', catchAll: null, ...parseReply(['550 5.7.1 Client host blocked']) }), ['smtp_blocked', 'smtp_blocked']);
  assert.deepEqual(await run({ stage: 'ehlo', code: 0, text: 'ECONNRESET' }), ['smtp_blocked', 'smtp_blocked']);
});

test('all of Microsoft shares one cap, and its queue holds up nobody else', async () => {
  const micro = ['acme-com.mail.protection.outlook.com', 'b-com.l-v1.mx.microsoft', 'c-gov.mail.protection.office365.us', 'hotmail-com.olc.protection.outlook.com'];
  const others = ['mx.notoutlook.com', 'outlook.com.evil.test', 'mx1.other.test'];
  const hosts = [...micro, ...others];
  const db = openDb(':memory:');
  const open = { micro: 0, other: 0 };
  const most = { micro: 0, other: 0 };
  const finished = [];
  const probe = async ({ host }) => {
    const kind = micro.includes(host) ? 'micro' : 'other';
    most[kind] = Math.max(most[kind], ++open[kind]);
    await new Promise((r) => setTimeout(r, 15));
    open[kind]--;
    finished.push(kind);
    return { stage: 'done', code: 250, enhanced: '2.1.5', text: 'ok', catchAll: false, tls: false };
  };
  const resolver = { resolveMx: async (d) => [{ exchange: hosts[Number(d.split('.')[0].slice(1))], priority: 1 }] };
  // Six places in all, three for Microsoft; its 40 checks arrive before the other 9.
  const verifier = createVerifier({ config: baseConfig({ smtpConcurrency: 6, smtpPerDomain: 5, smtpMicrosoft: 3 }), db, resolver, probe });
  const ask = (n, pick) => Array.from({ length: n }, (_, i) => verifier.verify(`u${i}@d${pick(i)}.test`));
  const answers = await Promise.all([...ask(40, (i) => i % micro.length), ...ask(9, (i) => micro.length + (i % others.length))]);
  db.close();
  assert.ok(answers.every((a) => a.result === 'deliverable'));
  assert.equal(most.micro, 3);
  assert.ok(most.other >= 3, `at most ${most.other} others at once`);
  assert.ok(finished.lastIndexOf('other') < 25, `others finished by ${finished.lastIndexOf('other')}`);
});
