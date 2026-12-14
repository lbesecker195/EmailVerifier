import os from 'node:os';

/** Every setting comes from the environment; nothing here is a secret by default. */
export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 4050);
  const heloName = env.PROBE_HELO || os.hostname();
  return {
    port,
    host: env.HOST || '127.0.0.1',
    baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    brand: env.BRAND_NAME || 'Email Verifier',
    contactEmail: env.CONTACT_EMAIL || '',
    dbPath: env.DB_PATH || './data/verifier.db',
    // Behind nginx the client address arrives in X-Real-IP; never trust it otherwise.
    trustProxy: env.TRUST_PROXY === '1',

    // The SMTP probe. HELO should be a name whose A record and PTR agree with this host.
    smtpProbe: env.SMTP_PROBE !== 'off',
    smtpPort: Number(env.SMTP_PORT || 25),
    heloName,
    // 'needed' encrypts a check only when the mail server wants it; 'always' whenever it can. Encrypting
    // takes about as long again as the rest of the check.
    smtpTls: env.SMTP_TLS === 'always' ? 'always' : 'needed',
    mailFrom: env.PROBE_MAIL_FROM || `verify@${heloName}`,
    smtpTimeoutMs: Number(env.SMTP_TIMEOUT_MS || 10000),
    smtpConnectTimeoutMs: Number(env.SMTP_CONNECT_TIMEOUT_MS || 5000),
    smtpConcurrency: Number(env.SMTP_CONCURRENCY || 10),
    smtpPerDomain: Number(env.SMTP_PER_DOMAIN || 2),
    // Microsoft gives each customer domain its own server name, so all of its servers share this one.
    smtpMicrosoft: Number(env.SMTP_MICROSOFT || 100),
    // When a mail server says "try later", how many seconds until each background retry. Empty: none.
    retryDelaysSec: (env.RETRY_DELAYS_SEC ?? '120,600,1800').split(',').map(Number).filter((n) => n > 0),

    // Money, in micro-USD (1 USD = 1,000,000). $0.00001 is 10.
    priceMicro: 10,
    startingCreditMicro: Number(env.STARTING_CREDIT_MICRO ?? 100000),
    // Credit is sold in $5 steps, $5 to $500 a purchase.
    topupStepUsd: 5,
    minTopupUsd: 5,
    maxTopupUsd: 500,
    stripeSecretKey: env.STRIPE_SECRET_KEY || '',
    // Signs the events Stripe sends; `npm run webhook` fetches it. Empty: no webhook, a timer asks instead.
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',

    // Abuse limits.
    perKeyPerMinute: Number(env.PER_KEY_PER_MINUTE || 1000),
    keysPerIpPerHour: Number(env.KEYS_PER_IP_PER_HOUR || 5),
    // The no-key check form on the home page: this many checks per IP address (IPv6: per /64) per UTC day.
    tryPerIpPerDay: Number(env.TRY_PER_IP_PER_DAY || 5),

    ssaUid: env.SSA_UID || '',
    ssaUrl: (env.SSA_URL || 'https://seriouslysimpleanalytics.com').replace(/\/$/, ''),
  };
}
