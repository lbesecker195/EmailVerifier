// Have Stripe tell the service when a top-up is paid. Makes the endpoint through Stripe's API and
// saves its signing secret in the env file; the secret is never printed. Safe to run again.
//   npm run webhook -- /etc/email-verifier.env     on the server, as root; then restart the service
import fs from 'node:fs';
import { loadConfig } from '../src/config.js';
import { createStripe } from '../src/billing.js';

const fail = (message) => { console.error(message); process.exit(1); };
const [envFile, ...rest] = process.argv.slice(2);
if (!envFile || rest.length) fail('Usage: npm run webhook -- <env file>');
// Before anything is made: Stripe tells the secret once, so it has to have somewhere to go.
try { fs.accessSync(envFile, fs.constants.R_OK | fs.constants.W_OK); } catch { fail(`Cannot read and write ${envFile}. Run this as root.`); }
process.loadEnvFile(envFile);

const config = loadConfig();
const stripe = createStripe({ config });
if (!stripe.enabled) fail(`STRIPE_SECRET_KEY is empty in ${envFile}.`);
if (!config.baseUrl.startsWith('https://')) fail(`BASE_URL must be the public https address; it is ${config.baseUrl}.`);

try {
  const { status, id, url, secret } = await stripe.ensureWebhook();
  if (secret) {
    const line = `STRIPE_WEBHOOK_SECRET=${secret}`;
    const text = fs.readFileSync(envFile, 'utf8');
    const has = /^STRIPE_WEBHOOK_SECRET=.*$/m;
    fs.writeFileSync(envFile, has.test(text) ? text.replace(has, line) : `${text.replace(/\n*$/, '\n')}${line}\n`);
  }
  console.log(`${id} ${status}: ${url}`);
  if (secret) console.log(`Signing secret saved in ${envFile}. Restart the service to use it.`);
} catch (err) { fail(err.message); }
