import { Resolver } from 'node:dns/promises';
import { parseAddress, baseLocal, suggestion } from './address.js';
import { DISPOSABLE_DOMAINS, FREE_PROVIDERS, ROLE_LOCALS, onList } from './lists.js';
import { probe as smtpProbe, classifyRcpt, catchAllFrom, strangerAt, worthEncrypting } from './smtp.js';
import { Semaphore, KeyedSemaphore } from './limits.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const TTL = { deliverable: 7 * DAY, undeliverable: 30 * DAY, accept_all: 7 * DAY };

// Reasons that usually clear up on their own within minutes, and how to ask again.
const RETRYABLE = new Set(['greylisted', 'temporary_failure', 'catch_all_unclear']);
const RETRY_PARALLEL = 3;
const MAX_PENDING_RETRIES = 10000;

/** Microsoft 365 and Outlook.com: acme-com.mail.protection.outlook.com, acme-com.l-v1.mx.microsoft, ... */
const isMicrosoft = (host) => /(^|\.)(outlook\.com|office365\.us|mx\.microsoft)$/i.test(host);

export const EXPLAIN = {
  deliverable: 'The receiving server confirmed this mailbox exists. Safe to send.',
  undeliverable: 'This address cannot receive mail. Do not send; it would bounce.',
  accept_all:
    'The domain accepts mail for every address, so no single mailbox can be confirmed from outside. ' +
    'Normal for many companies, and not a sign the address is wrong.',
  unknown: 'The mailbox could not be checked just now (the server did not give a usable answer). This answer is not charged.',
};

/**
 * Builds the verifier. `resolver` and `probe` are injectable so tests can run without
 * the network; production uses node's DNS and a real SMTP conversation.
 */
export function createVerifier({ config, db, resolver, probe = smtpProbe, clock = Date.now }) {
  const dns = resolver || new Resolver({ timeout: 3000, tries: 2 });
  const global = new Semaphore(config.smtpConcurrency);
  const perHost = new KeyedSemaphore(config.smtpPerDomain);
  const microsoft = new Semaphore(config.smtpMicrosoft);
  // Microsoft's own queue comes first, so a check waiting in it takes no place from anyone else.
  const inTurn = (host, fn) => {
    const next = () => global.run(() => perHost.run(host, fn));
    return isMicrosoft(host) ? microsoft.run(next) : next();
  };
  const mxCache = new Map();

  async function lookupMx(domain) {
    const hit = mxCache.get(domain);
    if (hit && hit.until > Date.now()) return hit.value;
    let value;
    try {
      const records = await dns.resolveMx(domain);
      if (records.length && records.every((r) => r.exchange === '' || r.exchange === '.')) value = { status: 'null_mx' };
      else {
        const hosts = records
          .filter((r) => r.exchange && r.exchange !== '.')
          .sort((a, b) => a.priority - b.priority)
          .map((r) => r.exchange.replace(/\.$/, '').toLowerCase());
        value = hosts.length ? { status: 'ok', hosts } : { status: 'no_mx' };
      }
    } catch (err) {
      if (err.code === 'ENOTFOUND') value = { status: 'no_domain' };
      else if (err.code === 'ENODATA') {
        // No MX: RFC 5321 falls back to the domain's own address record.
        const hasA = await dns.resolve4(domain).then((a) => a.length > 0, () => false)
          || await dns.resolve6(domain).then((a) => a.length > 0, () => false);
        value = hasA ? { status: 'ok', hosts: [domain], implicit: true } : { status: 'no_mx' };
      } else value = { status: 'dns_error' };
    }
    if (value.status !== 'dns_error') {
      mxCache.set(domain, { value, until: Date.now() + HOUR });
      if (mxCache.size > 20000) mxCache.clear();
    }
    return value;
  }

  // Hosts that turned an unencrypted conversation away and then answered an encrypted one.
  const wantsTls = new Set();

  /** Hold a conversation with one host, encrypted only if it wants that. Adds each one held to `talks`. */
  async function ask(host, rcpt, talks, catchAllCheck) {
    const once = (encrypt) => inTurn(host, async () => {
      const started = performance.now();
      const r = await probe({
        host, port: config.smtpPort, helo: config.heloName, mailFrom: config.mailFrom,
        rcpt, timeoutMs: config.smtpTimeoutMs, connectTimeoutMs: config.smtpConnectTimeoutMs, catchAllCheck, encrypt,
      });
      const held = { ...r, host, ms: Math.round(performance.now() - started) };
      talks.push(held);
      return held;
    });
    const encrypt = config.smtpTls === 'always' || wantsTls.has(host);
    const r = await once(encrypt);
    if (encrypt || !worthEncrypting(r)) return r;
    const again = await once(true);
    if (again.stage !== 'done') return r;
    if (again.tls && classifyRcpt(again).verdict !== 'blocked') {
      if (wantsTls.size > 20000) wantsTls.clear();
      wantsTls.add(host);
    }
    return again;
  }

  /** Ask up to two MX hosts about a mailbox. */
  async function talk(hosts, email, domain, talks) {
    // A domain that lately refused a made-up address is not asked about one again: one round trip
    // saved, and one refused recipient fewer against this IP's name.
    const refusesStrangers = db.domainCatchAll(domain) === false;
    let last = null;
    for (const host of hosts.slice(0, 2)) {
      last = await ask(host, email, talks, !refusesStrangers);
      if (last.stage === 'done') break;
    }
    if (refusesStrangers && last) Object.assign(last, { catchAll: false, known: true });
    else if (last?.stage === 'done' && classifyRcpt(last).verdict === 'exists' && last.catchAll === null) {
      // The mailbox was accepted but the made-up address got no clear answer. Some servers take
      // one recipient per connection, so ask about the made-up one alone before giving up.
      const second = await ask(last.host, strangerAt(domain), talks, false);
      if (second.stage === 'done') last.catchAll = catchAllFrom(second);
    }
    return last;
  }

  /**
   * Check one address. Returns the answer body (without billing fields). When the server asked
   * us to come back later, the address is queued and `retry_after` says when we will.
   */
  async function verify(input, options) {
    const answer = await check(input, options);
    if (RETRYABLE.has(answer.reason)) answer.retry_after = scheduleRetry(answer.email);
    else if (answer.result !== 'unknown') db.dropRetry(answer.email);
    return answer;
  }

  /** Seconds until the next background retry of this address, or null if there will be none. */
  function scheduleRetry(email) {
    const [delay] = config.retryDelaysSec;
    let due = db.retryFor(email)?.due_at;
    if (!due) {
      if (!delay || db.pendingRetries() >= MAX_PENDING_RETRIES) return null;
      due = clock() + delay * 1000;
      db.putRetry(email, 0, due);
    }
    return Math.max(1, Math.ceil((due - clock()) / 1000));
  }

  /** Ask again about every address that is due. A verdict lands in the cache for the next caller. */
  let retrying = false;
  async function runRetries() {
    if (retrying) return;
    retrying = true;
    try {
      for (let due; (due = db.dueRetries(clock(), RETRY_PARALLEL)).length;) {
        await Promise.all(due.map(async ({ email, attempt }) => {
          const answer = await check(email, { refresh: true, source: 'retry' }).catch(() => null);
          const next = config.retryDelaysSec[attempt + 1];
          if ((answer && answer.result !== 'unknown') || !next) db.dropRetry(email);
          else db.putRetry(email, attempt + 1, clock() + next * 1000);
        }));
      }
    } finally { retrying = false; }
  }

  /** Reach an answer, and keep a record of what the mail servers said on the way to it. */
  async function check(input, { refresh = false, source = 'live' } = {}) {
    const talks = [];
    const answer = await decide(input, refresh, talks);
    for (const t of talks) db.logProbe({ ...t, email: answer.email, result: answer.result, reason: answer.reason, source });
    return answer;
  }

  async function decide(input, refresh, talks) {
    const parsed = parseAddress(input);
    if (!parsed.ok) {
      return build({
        email: typeof input === 'string' ? input.trim().toLowerCase().slice(0, 254) : '',
        result: 'undeliverable', reason: 'invalid_syntax', checks: { syntax: false },
      });
    }
    const { email, local, domain } = parsed;
    const flags = {
      syntax: true,
      domain,
      disposable: onList(DISPOSABLE_DOMAINS, domain),
      role_account: ROLE_LOCALS.has(baseLocal(local)),
      free_provider: FREE_PROVIDERS.has(domain),
    };

    if (!refresh) {
      const cached = db.cachedResult(email);
      if (cached) return { retry_after: null, ...cached, cached: true };
    }

    const mx = await lookupMx(domain);
    const typo = () => (flags.free_provider ? null : suggestion(baseLocal(local), domain));
    if (mx.status === 'no_domain') return store(build({ email, result: 'undeliverable', reason: 'domain_not_found', checks: { ...flags, mx_found: false }, didYouMean: typo() }));
    if (mx.status === 'null_mx') return store(build({ email, result: 'undeliverable', reason: 'domain_accepts_no_mail', checks: { ...flags, mx_found: false } }));
    if (mx.status === 'no_mx') return store(build({ email, result: 'undeliverable', reason: 'no_mx_records', checks: { ...flags, mx_found: false }, didYouMean: typo() }));
    if (mx.status === 'dns_error') return build({ email, result: 'unknown', reason: 'dns_error', checks: { ...flags, mx_found: null }, didYouMean: typo() });

    const checks = { ...flags, mx_found: true, mx_host: mx.hosts[0] };
    if (!config.smtpProbe) return build({ email, result: 'unknown', reason: 'smtp_probe_disabled', checks: { ...checks, smtp_connected: null, catch_all: null } });

    // A domain already known to accept everything tells us nothing more per address.
    if (db.domainCatchAll(domain) === true) {
      return store(build({ email, result: 'accept_all', reason: 'accept_all', checks: { ...checks, smtp_connected: true, catch_all: true } }));
    }

    const r = await talk(mx.hosts, email, domain, talks);
    if (!r || r.stage !== 'done') {
      // A reply code means the server talked and refused us, for now (4xx) or outright; no code
      // after connecting means it went quiet; no connection at all means no MX host was reached.
      const connected = Boolean(r && r.stage !== 'connect');
      const temporary = r?.code >= 400 && r.code < 500;
      const reason = temporary ? 'temporary_failure' : r?.code > 0 ? 'smtp_blocked' : connected ? 'smtp_timeout' : 'smtp_unreachable';
      return build({
        email, result: 'unknown', reason,
        checks: { ...checks, mx_host: r?.host || checks.mx_host, smtp_connected: connected, catch_all: null, smtp_code: r?.code || null },
      });
    }

    const verdict = classifyRcpt(r);
    if (r.catchAll === false && !r.known) db.cacheDomain(domain, false, 7 * DAY);
    const smtpChecks = { ...checks, mx_host: r.host, smtp_connected: true, catch_all: r.catchAll, smtp_code: r.code };
    if (verdict.verdict === 'exists') {
      if (r.catchAll === true) {
        db.cacheDomain(domain, true, 7 * DAY);
        return store(build({ email, result: 'accept_all', reason: 'accept_all', checks: smtpChecks }));
      }
      // Accepted, but so might anything be: calling it deliverable would be a guess.
      if (r.catchAll === null) return build({ email, result: 'unknown', reason: 'catch_all_unclear', checks: smtpChecks });
      return store(build({ email, result: 'deliverable', reason: 'mailbox_exists', checks: smtpChecks }));
    }
    if (verdict.verdict === 'missing' || verdict.verdict === 'full' || verdict.verdict === 'disabled') {
      return store(build({ email, result: 'undeliverable', reason: verdict.reason, checks: { ...smtpChecks, catch_all: false } }));
    }
    return build({ email, result: 'unknown', reason: verdict.reason, checks: smtpChecks });
  }

  function store(answer) {
    const ttl = TTL[answer.result];
    if (ttl) db.cacheResult(answer.email, answer.result, answer, ttl);
    return answer;
  }

  return { verify, runRetries, lookupMx };
}

function build({ email, result, reason, checks, didYouMean = null }) {
  return {
    email,
    result,
    deliverable: result === 'deliverable' ? true : result === 'undeliverable' ? false : null,
    reason,
    explanation: EXPLAIN[result],
    checks: {
      syntax: true, domain: null, mx_found: null, mx_host: null, smtp_connected: null, smtp_code: null,
      catch_all: null, disposable: null, role_account: null, free_provider: null,
      ...checks,
    },
    did_you_mean: didYouMean,
    retry_after: null,
    cached: false,
    checked_at: new Date().toISOString(),
  };
}
