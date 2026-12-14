import net from 'node:net';

/**
 * A scriptable SMTP server on a random local port. `rcpt(address)` returns the reply line
 * for each RCPT TO (nothing to say nothing, 'hangup' to close); `greeting` replaces the 220 banner.
 */
export async function fakeSmtp({ greeting = '220 mx.test ESMTP ready', ehlo = ['250-mx.test hello', '250-SIZE 1000000', '250 8BITMIME'], mail = '250 2.1.0 OK', rcpt = () => '250 2.1.5 OK', silentAfterGreeting = false, onConnect = () => {}, onPacket = () => {} } = {}) {
  const seen = [];
  const server = net.createServer((sock) => {
    onConnect();
    sock.write(`${greeting}\r\n`);
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      onPacket(d.toString());
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        seen.push(line);
        if (silentAfterGreeting) continue;
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') sock.write(`${ehlo.join('\r\n')}\r\n`);
        else if (cmd === 'HELO') sock.write('250 mx.test\r\n');
        else if (cmd === 'MAIL') sock.write(`${mail}\r\n`);
        else if (cmd === 'RCPT') {
          const reply = rcpt(/<(.*)>/.exec(line)?.[1] || '');
          if (reply === 'hangup') sock.destroy();
          else if (reply) sock.write(`${reply}\r\n`);
        }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else if (cmd === 'DATA') { sock.write('554 no\r\n'); }
        else sock.write('502 unknown\r\n');
      }
    });
    sock.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, seen, close: () => new Promise((r) => server.close(r)) };
}

/** A DNS stand-in: MX answers by domain; anything missing is NXDOMAIN. */
export function fakeResolver(table) {
  const fail = (code) => Promise.reject(Object.assign(new Error(code), { code }));
  return {
    resolveMx: async (d) => {
      const v = table[d];
      if (v === undefined) return fail('ENOTFOUND');
      if (v === 'nodata') return fail('ENODATA');
      if (v === 'servfail') return fail('ESERVFAIL');
      return v;
    },
    resolve4: async (d) => (table[`A:${d}`] ? table[`A:${d}`] : fail('ENODATA')),
    resolve6: async () => fail('ENODATA'),
  };
}

export function baseConfig(overrides = {}) {
  return {
    port: 0, host: '127.0.0.1', baseUrl: 'http://verifier.test', brand: 'Email Verifier', contactEmail: '',
    dbPath: ':memory:', trustProxy: false, smtpProbe: true, smtpPort: 25, heloName: 'probe.test', smtpTls: 'needed',
    mailFrom: 'verify@probe.test', smtpTimeoutMs: 2000, smtpConnectTimeoutMs: 1000, smtpConcurrency: 4, smtpPerDomain: 2, smtpMicrosoft: 100, retryDelaysSec: [120, 600, 1800],
    priceMicro: 10, startingCreditMicro: 100000, topupStepUsd: 5, minTopupUsd: 5, maxTopupUsd: 500, stripeSecretKey: '',
    perKeyPerMinute: 120, keysPerIpPerHour: 5, tryPerIpPerDay: 5, ssaUid: '', ssaUrl: 'https://ssa.test',
    ...overrides,
  };
}
