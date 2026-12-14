import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  balance_micro INTEGER NOT NULL DEFAULT 0,
  calls_paid INTEGER NOT NULL DEFAULT 0,
  calls_free INTEGER NOT NULL DEFAULT 0,
  created_ip TEXT,
  created_at TEXT NOT NULL,
  per_minute INTEGER -- this account's own rate limit; null means the default
);
CREATE INDEX IF NOT EXISTS accounts_email ON accounts(email);

-- Money in and out other than per-call charges: starting credit and top-ups.
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  kind TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  ref TEXT UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS topups (
  session_id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  amount_micro INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  credited_at TEXT
);

-- Every call, kept.
CREATE TABLE IF NOT EXISTS lookups (
  id INTEGER PRIMARY KEY,
  account_id INTEGER REFERENCES accounts(id),
  endpoint TEXT NOT NULL,
  email TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT,
  cached INTEGER NOT NULL DEFAULT 0,
  cost_micro INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lookups_email ON lookups(email);

-- Uses of the no-key check form, per hashed client address (IPv6: per /64) per UTC day.
CREATE TABLE IF NOT EXISTS try_usage (
  client TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (client, day)
);
CREATE INDEX IF NOT EXISTS lookups_account ON lookups(account_id, created_at);

-- Names and companies sent with an address on the free endpoint.
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  company TEXT NOT NULL,
  domain TEXT NOT NULL,
  result TEXT NOT NULL,
  name_pattern TEXT,
  company_match INTEGER,
  account_id INTEGER REFERENCES accounts(id),
  times_seen INTEGER NOT NULL DEFAULT 1,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  UNIQUE (email, first_name, last_name, company)
);
CREATE INDEX IF NOT EXISTS contacts_domain ON contacts(domain);

CREATE TABLE IF NOT EXISTS email_cache (
  email TEXT PRIMARY KEY,
  result TEXT NOT NULL,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Addresses whose server said "try later", and when to ask it again (ms since the epoch).
CREATE TABLE IF NOT EXISTS retries (
  email TEXT PRIMARY KEY,
  attempt INTEGER NOT NULL,
  due_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS retries_due ON retries(due_at);

-- One row per SMTP conversation: what the mail server said, how long it took, and the verdict.
CREATE TABLE IF NOT EXISTS probes (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  mx_host TEXT NOT NULL,
  stage TEXT NOT NULL,
  code INTEGER,
  enhanced TEXT,
  reply TEXT,
  catch_all INTEGER,
  tls INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL,
  result TEXT NOT NULL,
  reason TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS probes_created ON probes(created_at);

CREATE TABLE IF NOT EXISTS domain_cache (
  domain TEXT PRIMARY KEY,
  catch_all INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

const now = () => new Date().toISOString();

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // Databases made before accounts could have their own rate limit.
  if (!db.prepare('PRAGMA table_info(accounts)').all().some((c) => c.name === 'per_minute')) {
    db.exec('ALTER TABLE accounts ADD COLUMN per_minute INTEGER');
  }

  const q = {
    insertAccount: db.prepare('INSERT INTO accounts (email, key_hash, key_prefix, balance_micro, created_ip, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    accountByHash: db.prepare('SELECT * FROM accounts WHERE key_hash = ?'),
    accountById: db.prepare('SELECT * FROM accounts WHERE id = ?'),
    accountsByEmail: db.prepare('SELECT * FROM accounts WHERE email = ? ORDER BY id'),
    ownLimits: db.prepare('SELECT * FROM accounts WHERE per_minute IS NOT NULL ORDER BY id'),
    setPerMinute: db.prepare('UPDATE accounts SET per_minute = ? WHERE id = ?'),
    grantedEmail: db.prepare("SELECT 1 FROM ledger l JOIN accounts a ON a.id = l.account_id WHERE a.email = ? AND l.kind = 'starting_credit' LIMIT 1"),
    insertLedger: db.prepare('INSERT INTO ledger (account_id, kind, amount_micro, ref, created_at) VALUES (?, ?, ?, ?, ?)'),
    credit: db.prepare('UPDATE accounts SET balance_micro = balance_micro + ? WHERE id = ?'),
    debit: db.prepare('UPDATE accounts SET balance_micro = balance_micro - ?, calls_paid = calls_paid + 1 WHERE id = ? AND balance_micro >= ?'),
    countFree: db.prepare('UPDATE accounts SET calls_free = calls_free + 1 WHERE id = ?'),
    insertLookup: db.prepare('INSERT INTO lookups (account_id, endpoint, email, result, reason, cached, cost_micro, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    upsertContact: db.prepare(`INSERT INTO contacts (email, first_name, last_name, company, domain, result, name_pattern, company_match, account_id, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (email, first_name, last_name, company) DO UPDATE SET
        result = excluded.result, name_pattern = excluded.name_pattern, company_match = excluded.company_match,
        times_seen = times_seen + 1, last_seen = excluded.last_seen`),
    getCache: db.prepare('SELECT payload FROM email_cache WHERE email = ? AND expires_at > ?'),
    putCache: db.prepare('INSERT INTO email_cache (email, result, payload, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (email) DO UPDATE SET result = excluded.result, payload = excluded.payload, expires_at = excluded.expires_at'),
    getDomain: db.prepare('SELECT catch_all FROM domain_cache WHERE domain = ? AND expires_at > ?'),
    putDomain: db.prepare('INSERT INTO domain_cache (domain, catch_all, expires_at) VALUES (?, ?, ?) ON CONFLICT (domain) DO UPDATE SET catch_all = excluded.catch_all, expires_at = excluded.expires_at'),
    insertProbe: db.prepare('INSERT INTO probes (email, mx_host, stage, code, enhanced, reply, catch_all, tls, ms, result, reason, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    getRetry: db.prepare('SELECT * FROM retries WHERE email = ?'),
    countRetries: db.prepare('SELECT COUNT(*) AS n FROM retries'),
    putRetry: db.prepare('INSERT INTO retries (email, attempt, due_at) VALUES (?, ?, ?) ON CONFLICT (email) DO UPDATE SET attempt = excluded.attempt, due_at = excluded.due_at'),
    dropRetry: db.prepare('DELETE FROM retries WHERE email = ?'),
    dueRetries: db.prepare('SELECT * FROM retries WHERE due_at <= ? ORDER BY due_at LIMIT ?'),
    insertTopup: db.prepare('INSERT INTO topups (session_id, account_id, amount_micro, created_at) VALUES (?, ?, ?, ?)'),
    getTopup: db.prepare('SELECT * FROM topups WHERE session_id = ?'),
    pendingTopups: db.prepare("SELECT * FROM topups WHERE account_id = ? AND status = 'pending' AND created_at > ? ORDER BY created_at DESC LIMIT 5"),
    allPendingTopups: db.prepare("SELECT * FROM topups WHERE status = 'pending' AND created_at > ? ORDER BY created_at LIMIT 200"),
    tryUse: db.prepare('INSERT INTO try_usage (client, day, count) VALUES (?, ?, 1) ON CONFLICT (client, day) DO UPDATE SET count = count + 1 WHERE count < ?'),
    tryCount: db.prepare('SELECT count FROM try_usage WHERE client = ? AND day = ?'),
    tryPrune: db.prepare('DELETE FROM try_usage WHERE day < ?'),
    markExpired: db.prepare("UPDATE topups SET status = 'expired' WHERE session_id = ? AND status = 'pending'"),
    markCredited: db.prepare("UPDATE topups SET status = 'credited', credited_at = ?, amount_micro = ? WHERE session_id = ? AND status = 'pending'"),
  };

  let lastTryDay = null;

  // Waiting for the disk on every write holds the service to about 3,600 checks a minute. With NORMAL a
  // power cut can lose the last few checks logged, never the database.
  db.exec('PRAGMA synchronous = NORMAL');

  /** For accounts and payments: all or nothing, and on the disk before it returns. */
  function tx(fn) {
    db.exec('PRAGMA synchronous = FULL');
    try {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    } finally { db.exec('PRAGMA synchronous = NORMAL'); }
  }

  return {
    raw: db,
    close: () => db.close(),

    createAccount({ email, keyHash, keyPrefix, startingCredit, ip }) {
      return tx(() => {
        const granted = q.grantedEmail.get(email);
        const credit = granted ? 0 : startingCredit;
        const { lastInsertRowid } = q.insertAccount.run(email, keyHash, keyPrefix, credit, ip || null, now());
        const id = Number(lastInsertRowid);
        if (credit > 0) q.insertLedger.run(id, 'starting_credit', credit, null, now());
        return q.accountById.get(id);
      });
    },
    accountByKeyHash: (hash) => q.accountByHash.get(hash) || null,
    accountById: (id) => q.accountById.get(id) || null,
    accountsByEmail: (email) => q.accountsByEmail.all(email),
    /** Accounts with their own rate limit, and how to set one (null: back to the default). */
    ownLimits: () => q.ownLimits.all(),
    setPerMinute: (id, perMinute) => q.setPerMinute.run(perMinute, id).changes === 1,

    /** Charge one paid call; false when the balance cannot cover it. */
    debit: (accountId, micro) => q.debit.run(micro, accountId, micro).changes === 1,
    countFree: (accountId) => q.countFree.run(accountId),

    logLookup({ accountId, endpoint, email, result, reason, cached, costMicro }) {
      q.insertLookup.run(accountId ?? null, endpoint, email, result, reason ?? null, cached ? 1 : 0, costMicro || 0, now());
    },
    saveContact({ email, firstName, lastName, company, domain, result, namePattern, companyMatch, accountId }) {
      const t = now();
      q.upsertContact.run(email, firstName, lastName, company, domain, result, namePattern ?? null,
        companyMatch === null || companyMatch === undefined ? null : companyMatch ? 1 : 0, accountId ?? null, t, t);
    },

    cachedResult(email) {
      const row = q.getCache.get(email, Date.now());
      return row ? JSON.parse(row.payload) : null;
    },
    cacheResult(email, result, payload, ttlMs) {
      q.putCache.run(email, result, JSON.stringify(payload), Date.now() + ttlMs);
    },
    domainCatchAll(domain) {
      const row = q.getDomain.get(domain, Date.now());
      return row ? row.catch_all === 1 : null;
    },
    cacheDomain(domain, catchAll, ttlMs) {
      q.putDomain.run(domain, catchAll ? 1 : 0, Date.now() + ttlMs);
    },

    logProbe({ email, host, stage, code, enhanced, text, catchAll, tls, ms, result, reason, source }) {
      q.insertProbe.run(email, host, stage, code ?? null, enhanced ?? null, text ? String(text).slice(0, 300) : null,
        catchAll === true ? 1 : catchAll === false ? 0 : null, tls ? 1 : 0, ms, result, reason ?? null, source, now());
    },

    retryFor: (email) => q.getRetry.get(email) || null,
    pendingRetries: () => q.countRetries.get().n,
    putRetry: (email, attempt, dueAt) => q.putRetry.run(email, attempt, dueAt),
    dropRetry: (email) => q.dropRetry.run(email),
    dueRetries: (at, limit) => q.dueRetries.all(at, limit),

    createTopup: (sessionId, accountId, micro) => q.insertTopup.run(sessionId, accountId, micro, now()),
    topup: (sessionId) => q.getTopup.get(sessionId) || null,
    pendingTopups: (accountId, sinceIso) => q.pendingTopups.all(accountId, sinceIso),
    allPendingTopups: (sinceIso) => q.allPendingTopups.all(sinceIso),
    expireTopup: (sessionId) => q.markExpired.run(sessionId),
    /** Count one use of the check form; false (and nothing counted) once `max` is reached that day. */
    tryUse(client, day, max) {
      if (day !== lastTryDay) { q.tryPrune.run(day); lastTryDay = day; }
      return q.tryUse.run(client, day, max).changes === 1;
    },
    tryCount: (client, day) => q.tryCount.get(client, day)?.count ?? 0,
    /** Credit a paid top-up exactly once, however many times it is reported. */
    creditTopup(sessionId, amountMicro) {
      return tx(() => {
        const row = q.getTopup.get(sessionId);
        if (!row || q.markCredited.run(now(), amountMicro, sessionId).changes !== 1) return false;
        q.credit.run(amountMicro, row.account_id);
        q.insertLedger.run(row.account_id, 'topup', amountMicro, sessionId, now());
        return true;
      });
    },
  };
}
