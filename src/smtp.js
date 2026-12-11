import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';

/**
 * The made-up address used to test whether a domain accepts everything. It is the same one
 * every time for a domain, so a server that greylists it the first time recognises it later.
 */
export function strangerAt(domain) {
  return `zz${crypto.createHash('sha256').update(`stranger:${domain}`).digest('hex').slice(0, 16)}@${domain}`;
}

const TOO_MUCH = /too many|rate.?limit|try again|throttl|too busy/i;

/**
 * What the reply to a made-up address says about the domain: true, it accepts everything;
 * false, it refuses strangers; null, the reply settles nothing (a stall, a 4xx, a rate limit).
 */
export function catchAllFrom({ code, enhanced, text = '' }) {
  if (code === 250 || code === 251) return true;
  if (code >= 500 && code < 600 && !TOO_MUCH.test(text)) return false;
  if (code >= 400 && classifyRcpt({ code, enhanced, text }).verdict === 'missing') return false;
  return null;
}

/**
 * One SMTP conversation with one MX host: EHLO, STARTTLS if `encrypt` and offered, MAIL FROM,
 * RCPT TO the address, RCPT TO a made-up address at the same domain (the catch-all
 * test), QUIT. Nothing is ever sent: the conversation ends before DATA.
 *
 * Resolves to:
 *   { stage, code, enhanced, text, rcpt, catchAll, tls, canEncrypt }
 * where `stage` is the step the conversation reached ('connect' | 'greeting' | 'ehlo' |
 * 'mail' | 'rcpt' | 'done') and `rcpt` is the reply to the real address, if one came.
 */
export function probe({ host, port = 25, helo, mailFrom, rcpt, timeoutMs = 10000, connectTimeoutMs = 5000, catchAllCheck = true, encrypt = false }) {
  return new Promise((resolve) => {
    // IPv4 always: HELO and SPF name the IPv4 address, and a greylisting server only lets a
    // retry through from the address it turned away the first time.
    let socket = net.connect({ host, port, family: 4 });
    let buffer = '';
    let lines = [];
    let waiting = null;
    let replies = []; // answered before anyone asked: pipelined replies share a packet
    let finished = false;
    let usedTls = false;
    let canEncrypt = false;
    let stage = 'connect';
    let rcptReply = null;
    const deadline = setTimeout(() => finish({ stage, code: 0, text: 'timeout' }), timeoutMs);
    const connectDeadline = setTimeout(() => { if (stage === 'connect') finish({ stage, code: 0, text: 'timeout' }); }, connectTimeoutMs);

    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      clearTimeout(connectDeadline);
      try { socket.end('QUIT\r\n'); } catch { /* already gone */ }
      setTimeout(() => socket.destroy(), 250).unref();
      // A timeout during the catch-all test still has the answer about the real address.
      if (rcptReply && result.stage === 'rcpt') resolve({ tls: usedTls, canEncrypt, stage: 'done', ...rcptReply, rcpt: rcptReply, catchAll: null });
      else resolve({ tls: usedTls, canEncrypt, ...result });
    }

    function onData(chunk) {
      buffer += chunk.toString('latin1');
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        lines.push(line);
        // A reply ends on "NNN " (space) or a bare "NNN"; "NNN-" continues it.
        if (/^\d{3}(?: |$)/.test(line)) {
          const reply = parseReply(lines);
          lines = [];
          if (waiting) { const w = waiting; waiting = null; w(reply); } else replies.push(reply);
        }
      }
    }

    function attach(sock) {
      sock.on('data', onData);
      sock.on('error', (err) => finish({ stage, code: 0, text: err.code || err.message }));
      sock.on('close', () => finish({ stage, code: 0, text: 'connection closed' }));
    }
    attach(socket);

    const next = () => (replies.length ? Promise.resolve(replies.shift()) : new Promise((r) => { waiting = r; }));
    const send = (cmd) => { socket.write(`${cmd}\r\n`); return next(); };

    (async () => {
      await new Promise((r) => socket.once('connect', r));
      stage = 'greeting';
      const greeting = await next();
      if (greeting.code !== 220) return finish({ stage, ...greeting });

      stage = 'ehlo';
      let ehlo = await send(`EHLO ${helo}`);
      if (ehlo.code !== 250) {
        ehlo = await send(`HELO ${helo}`);
        if (ehlo.code !== 250) return finish({ stage, ...ehlo });
      }

      canEncrypt = /^STARTTLS$/im.test(ehlo.text);
      if (encrypt && canEncrypt) {
        const ready = await send('STARTTLS');
        if (ready.code === 220) {
          socket.removeAllListeners('data');
          socket.removeAllListeners('error');
          socket.removeAllListeners('close');
          const plain = socket;
          // MX certificates are very often self-signed or for another name; the probe
          // sends no content, so encryption without authentication is what we want.
          socket = tls.connect({ socket: plain, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false });
          attach(socket);
          await new Promise((r) => socket.once('secureConnect', r));
          usedTls = true;
          buffer = '';
          replies = [];
          ehlo = await send(`EHLO ${helo}`);
          if (ehlo.code !== 250) return finish({ stage, ...ehlo });
        }
      }

      stage = 'mail';
      const ask = `RCPT TO:<${rcpt}>`;
      // Where the server takes several commands at once, MAIL and RCPT share one round trip.
      const pipelining = /^PIPELINING$/im.test(ehlo.text);
      const mail = await send(`MAIL FROM:<${mailFrom}>${pipelining ? `\r\n${ask}` : ''}`);
      if (mail.code !== 250) return finish({ stage, ...mail });

      stage = 'rcpt';
      const reply = await (pipelining ? next() : send(ask));
      rcptReply = reply;
      let catchAll = null;
      // Asked on a "try later" too: greylisting counts each recipient on its own, so the made-up
      // address has to have knocked once before a retry can get an answer about it.
      if (catchAllCheck && (reply.code === 250 || reply.code === 251 || (reply.code >= 400 && reply.code < 500))) {
        const domain = rcpt.slice(rcpt.lastIndexOf('@') + 1);
        catchAll = catchAllFrom(await send(`RCPT TO:<${strangerAt(domain)}>`));
      }
      finish({ stage: 'done', ...reply, rcpt: reply, catchAll });
    })().catch((err) => finish({ stage, code: 0, text: err?.code || err?.message || 'error' }));
  });
}

export function parseReply(lines) {
  const code = Number(lines[lines.length - 1].slice(0, 3));
  const text = lines.map((l) => l.slice(4)).join('\n');
  const m = /^([245])\.(\d{1,3})\.(\d{1,3})\b/.exec(text);
  return { code, enhanced: m ? `${m[1]}.${m[2]}.${m[3]}` : null, text };
}

const NOT_FOUND_WORDS = /(user unknown|unknown user|no such (user|mailbox|recipient)|does not exist|doesn't exist|not exist|recipient (address )?rejected|invalid (recipient|mailbox|address)|mailbox (unavailable|not found|does not)|address rejected|no mailbox|not a valid|unrouteable|unroutable|recipientnotfound|account (is )?(disabled|inactive)|user not found|undeliverable address|no such address|addressee unknown|this user doesn't have)/i;
const POLICY_WORDS = /(spamhaus|block(ed|list)|blacklist|reputation|policy|denied|not allowed|rbl|banned|rejected due to|client host|too many|rate limit|try again later|access denied|relay)/i;

const WANTS_TLS = /starttls|\btls\b|encrypt/i;

/**
 * Whether an unencrypted conversation failed in a way an encrypted one might not: it was cut short,
 * or the reply mentions encryption. Any other refusal comes out the same either way, so asking
 * twice would only annoy a server that already dislikes us.
 */
export function worthEncrypting(r) {
  if (r.tls || !r.canEncrypt || r.text === 'timeout') return false;
  if (r.stage !== 'done') return true;
  return r.code >= 400 && WANTS_TLS.test(r.text);
}

/**
 * Turn the reply to RCPT TO into a verdict about the mailbox.
 * Returns { verdict: 'exists' | 'missing' | 'full' | 'disabled' | 'blocked' | 'temporary', reason }.
 */
export function classifyRcpt({ code, enhanced, text }) {
  if (code === 250 || code === 251) return { verdict: 'exists' };
  if (code >= 400 && code < 500) {
    // Postfix can check an address with the real mail host first, and passes that host's final
    // "no such user" on as a 4xx: "450 4.1.1 ... unverified address: host x said: 550 5.1.1 ..."
    const relayed = /unverified address:[\s\S]*?\bsaid:\s*(5\d\d[\s\S]*)/i.exec(text);
    if (relayed) {
      const inner = classifyRcpt(parseReply([relayed[1]]));
      if (['missing', 'full', 'disabled'].includes(inner.verdict)) return inner;
    }
    if (enhanced === '4.2.2' || /over quota|mailbox full|quota exceeded/i.test(text)) return { verdict: 'temporary', reason: 'mailbox_full' };
    return { verdict: 'temporary', reason: /grey|gray/i.test(text) ? 'greylisted' : 'temporary_failure' };
  }
  if (code >= 500) {
    if (enhanced) {
      const [, subject, detail] = enhanced.split('.');
      if (subject === '7') return { verdict: 'blocked', reason: 'smtp_blocked' };
      if (enhanced === '5.2.2') return { verdict: 'full', reason: 'mailbox_full' };
      if (enhanced === '5.2.1') return { verdict: 'disabled', reason: 'mailbox_disabled' };
      if (subject === '1' && ['1', '0', '6', '10'].includes(detail)) return { verdict: 'missing', reason: 'mailbox_not_found' };
    }
    if (POLICY_WORDS.test(text) && !NOT_FOUND_WORDS.test(text)) return { verdict: 'blocked', reason: 'smtp_blocked' };
    if (NOT_FOUND_WORDS.test(text)) return { verdict: 'missing', reason: 'mailbox_not_found' };
    if (enhanced && enhanced.startsWith('5.1.')) return { verdict: 'missing', reason: 'mailbox_not_found' };
    // A bare 550 with no words we recognise: most servers mean "no such user", but
    // calling it dead on that alone would wrongly bury real addresses.
    return { verdict: 'blocked', reason: 'smtp_rejected_unclear' };
  }
  return { verdict: 'temporary', reason: 'smtp_unavailable' };
}
