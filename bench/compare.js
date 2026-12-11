// Check the same addresses encrypted and not, and report any answer that differs.
// Run it on the box the service runs on. It sends no mail and keeps nothing.
//   npm run compare                    the lists `npm run bench` uses
//   npm run compare -- --sample 100    and one address from each of 100 domains in DB_PATH
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createVerifier } from '../src/verify.js';
import { parseList } from './score.js';

const config = loadConfig();
const read = (name) => { const f = new URL(name, import.meta.url); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
const emails = [...parseList(read('./addresses.csv')), ...parseList(read('./private.csv'))].map((r) => r.email);
const at = process.argv.indexOf('--sample');
if (at > 0) {
  const n = Number(process.argv[at + 1]);
  if (!(n > 0)) { console.error('--sample needs a number above 0'); process.exit(1); }
  const live = new DatabaseSync(config.dbPath, { readOnly: true });
  emails.push(...live.prepare("SELECT email FROM (SELECT MIN(email) email FROM lookups WHERE email LIKE '%@%' GROUP BY substr(email, instr(email, '@'))) ORDER BY random() LIMIT ?").all(n).map((r) => r.email));
}

const modes = Object.fromEntries(['always', 'needed'].map((smtpTls) => {
  const db = openDb(':memory:');
  return [smtpTls, { db, verifier: createVerifier({ config: { ...config, smtpTls, retryDelaysSec: [] }, db }) }];
}));

/** Both answers about each address, taking turns to go first so that neither always meets a cold server. */
async function askBoth(list) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < list.length) {
      const i = next++;
      const r = { email: list[i] };
      for (const mode of i % 2 ? ['always', 'needed'] : ['needed', 'always']) {
        const { result, reason } = await modes[mode].verifier.verify(list[i], { refresh: true });
        r[mode] = { result, reason };
      }
      out[i] = r;
    }
  }));
  return out;
}

const took = (mode) => {
  const ms = modes[mode].db.raw.prepare("SELECT SUM(ms) ms FROM probes GROUP BY email HAVING SUM(stage != 'done') = 0 ORDER BY 1").all().map((r) => r.ms);
  return ms[Math.floor(ms.length / 2)] ?? 0;
};

const first = await askBoth(emails);
const times = { always: took('always'), needed: took('needed') };
const [{ n: fellBack }] = modes.needed.db.raw.prepare('SELECT COUNT(DISTINCT email) n FROM probes WHERE tls = 1').all();
// Mail servers have moods: ask again about the ones that differed, and believe the second answer.
const differed = first.filter((r) => r.always.result !== r.needed.result);
const second = await askBoth(differed.map((r) => r.email));
const still = second.filter((r) => r.always.result !== r.needed.result);
const oneUnknown = still.filter((r) => r.always.result === 'unknown' || r.needed.result === 'unknown');

const count = (mode, result) => first.filter((r) => r[mode].result === result).length;
for (const r of still) console.log(`${r.email.split('@')[1]}: encrypted ${r.always.result} (${r.always.reason}), unencrypted ${r.needed.result} (${r.needed.reason})`);
console.log(`${emails.length} addresses: ${emails.length - still.length} same answer, ${still.length - oneUnknown.length} different, ${oneUnknown.length} unknown one way only (${differed.length} differed on the first try)`);
for (const result of ['deliverable', 'accept_all', 'undeliverable', 'unknown']) console.log(`  ${result.padEnd(14)} encrypted ${count('always', result)}, unencrypted ${count('needed', result)}`);
console.log(`median time: encrypted ${times.always}ms, unencrypted ${times.needed}ms; ${fellBack} unencrypted checks ended up encrypted`);
process.exit(0);
