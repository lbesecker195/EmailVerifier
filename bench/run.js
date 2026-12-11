// Check addresses whose true answer is known and report how often the verifier gets them right.
// Run it on the box the service runs on. It sends no mail and keeps nothing.
import fs from 'node:fs';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createVerifier } from '../src/verify.js';
import { parseList, score } from './score.js';

const read = (name) => { const f = new URL(name, import.meta.url); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
const list = [...parseList(read('./addresses.csv')), ...parseList(read('./private.csv'))];
const db = openDb(':memory:');
const verifier = createVerifier({ config: { ...loadConfig(), retryDelaysSec: [] }, db });

const rows = await Promise.all(list.map(async ({ email, expected }) => {
  const a = await verifier.verify(email);
  return { email, expected, result: a.result, reason: a.reason, score: score(expected, a.result) };
}));

const count = (s) => rows.filter((r) => r.score === s).length;
const pct = (n, of) => (of ? `${((100 * n) / of).toFixed(1)}%` : 'n/a');
for (const r of rows.filter((x) => x.score !== 'right')) console.log(`${r.score.padEnd(10)} ${r.email}: expected ${r.expected}, got ${r.result} (${r.reason})`);
const decided = count('right') + count('wrong');
const times = db.raw.prepare('SELECT ms FROM probes ORDER BY ms').all().map((r) => r.ms);
console.log(`${rows.length} addresses: ${count('right')} right, ${count('wrong')} wrong, ${count('undecided')} undecided`);
console.log(`accuracy when decided ${pct(count('right'), decided)}, decided ${pct(decided, rows.length)}, median conversation ${times[Math.floor(times.length / 2)] ?? 0}ms`);
process.exit(0);
