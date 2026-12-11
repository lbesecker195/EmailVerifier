// What the live database says about the verifier: verdicts, unknown reasons, timings, retries.
//   npm run stats                  all time, the database in DB_PATH
//   npm run stats -- --days 1      the last day only
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../src/config.js';

const at = process.argv.indexOf('--days');
const days = at > 0 ? Number(process.argv[at + 1]) : null;
if (at > 0 && !(days > 0)) { console.error('--days needs a number above 0'); process.exit(1); }
const since = days ? new Date(Date.now() - days * 86400_000).toISOString() : '';
const db = new DatabaseSync(loadConfig().dbPath, { readOnly: true });
const all = (sql, ...args) => db.prepare(sql).all(...args);
const table = (title, rows) => { console.log(`\n${title}`); if (!rows.length) console.log('  none'); for (const [k, v] of rows) console.log(`  ${String(k).padEnd(34)} ${v}`); };
const pct = (n, of) => `${n} (${((100 * n) / of).toFixed(1)}%)`;

const verdicts = all('SELECT result, COUNT(*) n FROM lookups WHERE created_at > ? GROUP BY 1 ORDER BY n DESC', since);
const total = verdicts.reduce((s, r) => s + r.n, 0);
table(`Answers given: ${total}`, verdicts.map((r) => [r.result, pct(r.n, total)]));

const unknown = all("SELECT reason, COUNT(*) n FROM lookups WHERE result = 'unknown' AND created_at > ? GROUP BY 1 ORDER BY n DESC", since);
table('Why unknown', unknown.map((r) => [r.reason, r.n]));

const hosts = all("SELECT mx_host, COUNT(*) n, MAX(reply) reply FROM probes WHERE result = 'unknown' AND created_at > ? GROUP BY 1 ORDER BY n DESC LIMIT 10", since);
table('Mail hosts behind the unknowns', hosts.map((r) => [r.mx_host, `${r.n}  ${String(r.reply || '').replace(/\s+/g, ' ').slice(0, 80)}`]));

const ms = all('SELECT ms FROM probes WHERE created_at > ? ORDER BY ms', since).map((r) => r.ms);
const [{ n: encrypted }] = all('SELECT COUNT(*) n FROM probes WHERE tls = 1 AND created_at > ?', since);
const p = (q) => `${ms[Math.min(ms.length - 1, Math.floor(ms.length * q))]}ms`;
table(`SMTP conversations: ${ms.length}`, ms.length ? [['half finish within', p(0.5)], ['90% within', p(0.9)], ['99% within', p(0.99)], ['encrypted', pct(encrypted, ms.length)]] : []);

const retried = all("SELECT email, MAX(result != 'unknown') settled FROM probes WHERE source = 'retry' AND created_at > ? GROUP BY 1", since);
const settled = retried.filter((r) => r.settled).length;
const [{ n: waiting }] = all('SELECT COUNT(*) n FROM retries');
table('Background retries', [['addresses retried', retried.length], ['settled by a retry', retried.length ? pct(settled, retried.length) : 0], ['waiting now', waiting]]);
