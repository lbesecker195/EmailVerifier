import http from 'node:http';
import { loadConfig } from './src/config.js';
import { openDb } from './src/db.js';
import { createVerifier } from './src/verify.js';
import { createStripe } from './src/billing.js';
import { createAnalytics } from './src/analytics.js';
import { createApp } from './src/app.js';

const config = loadConfig();
const db = openDb(config.dbPath);
const verifier = createVerifier({ config, db });
const stripe = createStripe({ config, db });
const analytics = createAnalytics(config);
const handle = createApp({ config, db, verifier, stripe, analytics });

const server = http.createServer((req, res) => { handle(req, res); });
// A mailbox probe can take 20s; nginx allows 60s. Keep the socket open a little longer than that.
server.requestTimeout = 75_000;
server.headersTimeout = 20_000;
server.listen(config.port, config.host, () => {
  console.log(`${config.brand} on http://${config.host}:${config.port} (base ${config.baseUrl}; smtp probe ${config.smtpProbe ? `on, helo ${config.heloName}` : 'off'}; stripe ${stripe.enabled ? `on, webhook ${stripe.webhookEnabled ? 'on' : 'off'}` : 'off'})`);
});

// Credit paid top-ups that neither Stripe's webhook nor the return page has.
if (stripe.enabled) setInterval(() => { stripe.sweep().catch(() => {}); }, stripe.sweepMinutes * 60_000).unref();

// Ask again about addresses whose mail server said "try later".
setInterval(() => { verifier.runRetries().catch((err) => console.error(`retries failed: ${err.message}`)); }, 5000).unref();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => { db.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
