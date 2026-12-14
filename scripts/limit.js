// Show or set one account's own rate limit. The running service picks it up on the next request.
//   npm run limit                              accounts that have their own limit
//   npm run limit -- jane@company.com 10000    requests a minute for that account
//   npm run limit -- 3 default                 account 3 goes back to the default
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';

const fail = (message) => { console.error(message); process.exit(1); };
const config = loadConfig();
const db = openDb(config.dbPath);
const [who, value, ...rest] = process.argv.slice(2);
const show = (a) => console.log(`  ${a.id}  ${a.email}  ${a.per_minute ? `${a.per_minute} a minute` : `default (${config.perKeyPerMinute} a minute)`}`);

if (!who) {
  const own = db.ownLimits();
  console.log(`Default: ${config.perKeyPerMinute} a minute. Accounts with their own limit: ${own.length || 'none'}`);
  own.forEach(show);
} else {
  const perMinute = value === 'default' ? null : Number(value);
  if (rest.length || (perMinute !== null && !(Number.isInteger(perMinute) && perMinute > 0))) {
    fail('Usage: npm run limit -- <email or account id> <requests a minute, or "default">');
  }
  const found = /^\d+$/.test(who) ? [db.accountById(Number(who))].filter(Boolean) : db.accountsByEmail(who.toLowerCase());
  if (!found.length) fail(`No account for ${who}.`);
  if (found.length > 1) { found.forEach(show); fail(`${who} has ${found.length} accounts. Use the id.`); }
  db.setPerMinute(found[0].id, perMinute);
  show(db.accountById(found[0].id));
}
