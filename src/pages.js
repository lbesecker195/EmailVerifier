/** Public pages: home, docs, pricing, terms, privacy, llms.txt, OpenAPI. Plain strings, no templates. */

export const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
:root{--bg:#fbfbf9;--fg:#1d1d1b;--muted:#6b6b66;--line:#e4e3dd;--card:#fff;--accent:#0f6e56;--code:#f1f0ea}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--fg:#ecebe6;--muted:#9c9b95;--line:#2e2e2b;--card:#1c1c1a;--accent:#4fc3a1;--code:#232320}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent)}main{max-width:780px;margin:0 auto;padding:24px 16px 64px}
header.top{max-width:780px;margin:0 auto;padding:20px 16px 0;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header.top .brand{font-weight:700;text-decoration:none;color:var(--fg);margin-right:auto}
header.top nav a{margin-left:14px;color:var(--muted);text-decoration:none}header.top nav a:hover{color:var(--fg)}
h1{font-size:2rem;line-height:1.2;margin:28px 0 8px}h2{margin-top:40px;font-size:1.3rem}h3{margin-top:28px;font-size:1.05rem}
.lede{font-size:1.15rem;color:var(--muted);margin-top:0}
pre,code{font:13.5px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}code{background:var(--code);padding:1px 5px;border-radius:4px}
pre{background:var(--code);padding:14px 16px;border-radius:8px;overflow-x:auto}pre code{background:none;padding:0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin:24px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px}
.card .price{font-size:1.6rem;font-weight:700}.card .what{color:var(--muted);font-size:.95rem}
table{width:100%;border-collapse:collapse;margin:12px 0;font-size:.95rem}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600}td code{white-space:nowrap}
form.key{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}form.key select{padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);font:inherit}
form.key input{flex:1 1 220px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);font:inherit}
form.key button{padding:10px 16px;border:0;border-radius:8px;background:var(--accent);color:#fff;font:inherit;font-weight:600;cursor:pointer}
#key-out{display:none}form.key button:disabled{opacity:.6;cursor:wait}
.note{color:var(--muted);font-size:.9rem;margin:-4px 0 12px}
.verdict{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 18px;margin:0 0 20px}.verdict table{margin:4px 0 8px}
.v-head{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.v-email{font-weight:600;word-break:break-all}
.v-badge{padding:3px 10px;border-radius:999px;font-weight:700;font-size:.9rem;background:var(--code)}
.v-badge.deliverable{background:#0f6e56;color:#fff}.v-badge.undeliverable{background:#b42318;color:#fff}
.v-badge.accept_all{background:#b54708;color:#fff}.v-badge.unknown,.v-badge.limit{background:var(--code);color:var(--fg)}
.verdict summary{cursor:pointer;color:var(--muted);font-size:.9rem}footer{max-width:780px;margin:0 auto;padding:24px 16px 40px;color:var(--muted);font-size:.9rem;border-top:1px solid var(--line)}
footer a{color:var(--muted)}
`;

function layout(config, { title, description, path, body }) {
  const tracker = config.ssaUid
    ? `<script src="${h(config.ssaUrl)}/wa.js" data-site="${h(config.ssaUid)}" data-forms="false" data-capture-sensitive="false" defer></script>`
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(title)}</title><meta name="description" content="${h(description)}">
<link rel="canonical" href="${h(config.baseUrl + path)}"><link rel="alternate" type="text/plain" href="${h(config.baseUrl)}/llms.txt" title="llms.txt">
<meta property="og:title" content="${h(title)}"><meta property="og:description" content="${h(description)}"><meta property="og:type" content="website">
<style>${CSS}</style></head><body>
<header class="top"><a class="brand" href="/">${h(config.brand)}</a><nav><a href="/docs">Docs</a><a href="/pricing">Pricing</a><a href="/llms.txt">llms.txt</a></nav></header>
<main>${body}</main>
<footer>${h(config.brand)} · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/openapi.json">OpenAPI</a>${config.contactEmail ? ` · <a href="mailto:${h(config.contactEmail)}">${h(config.contactEmail)}</a>` : ''}${config.ssaUid ? ' · analytics by <a href="https://seriouslysimpleanalytics.com/" rel="noopener">SeriouslySimpleAnalytics</a>' : ''}</footer>
${tracker}</body></html>`;
}

const KEY_FORM = `
<form class="key" id="key-form"><input type="email" name="email" placeholder="you@company.com" required aria-label="Your email"><button type="submit">Get a free API key</button></form>
<pre id="key-out"><code></code></pre>
<script>
document.getElementById('key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = document.getElementById('key-out');
  const res = await fetch('/v1/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: e.target.email.value }) });
  out.style.display = 'block';
  out.firstChild.textContent = JSON.stringify(await res.json(), null, 2);
});
</script>`;

function CHECK_FORM(config) {
  return `
<form class="key" id="check-form">
  <input type="email" name="email" placeholder="jane.doe@company.com" required aria-label="Email address to check" autocomplete="off" spellcheck="false">
  <button type="submit">Check address</button>
</form>
<p class="note" id="check-note">${config.tryPerIpPerDay} free checks a day, no sign-up. Nothing is sent to the address.</p>
<div class="verdict" id="check-out" hidden>
  <div class="v-head"><span class="v-badge" id="v-badge"></span><span class="v-email" id="v-email"></span></div>
  <p id="v-why"></p>
  <table id="v-checks"></table>
  <details><summary>Raw JSON</summary><pre><code id="v-json"></code></pre></details>
</div>
<script>
(() => {
  const form = document.getElementById('check-form');
  const out = document.getElementById('check-out');
  const note = document.getElementById('check-note');
  const LABEL = { deliverable: 'Deliverable', undeliverable: 'Undeliverable', accept_all: 'Accepts all mail', unknown: 'Unknown' };
  const yn = (v) => (v === true ? 'yes' : v === false ? 'no' : 'n/a');
  const row = (k, v) => { const tr = document.createElement('tr'); const th = document.createElement('th'); const td = document.createElement('td'); th.textContent = k; td.textContent = v; tr.append(th, td); return tr; };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true; button.textContent = 'Checking…';
    try {
      const res = await fetch('/v1/try', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: form.email.value.trim() }) });
      const d = await res.json().catch(() => ({}));
      out.hidden = false;
      document.getElementById('v-json').textContent = JSON.stringify(d, null, 2);
      const badge = document.getElementById('v-badge');
      const checks = document.getElementById('v-checks');
      checks.replaceChildren();
      if (!res.ok) {
        badge.className = 'v-badge limit'; badge.textContent = res.status === 429 ? 'Daily limit reached' : 'Could not check';
        document.getElementById('v-email').textContent = '';
        document.getElementById('v-why').textContent = d.message || 'Something went wrong. Try again shortly.';
        if (res.status === 429) note.textContent = 'No free checks left today from this connection. Get a free API key below for more.';
        return;
      }
      badge.className = 'v-badge ' + d.result; badge.textContent = LABEL[d.result] || d.result;
      document.getElementById('v-email').textContent = d.email;
      document.getElementById('v-why').textContent = d.explanation + (d.did_you_mean ? ' Did you mean ' + d.did_you_mean + '?' : '') +
        (d.retry_after ? ' We will ask again in about ' + Math.ceil(d.retry_after / 60) + ' min; check again after that.' : '');
      const c = d.checks || {};
      checks.append(
        row('Reason', d.reason),
        row('Mail server', c.mx_host || 'none found'),
        row('Catch-all domain', yn(c.catch_all)),
        row('Disposable', yn(c.disposable)),
        row('Role address', yn(c.role_account)),
        row('Free provider', yn(c.free_provider)),
      );
      note.textContent = d.checks_left_today + ' of ' + d.limit_per_day + ' free checks left today. Need more? Get a free API key below.';
    } catch {
      out.hidden = false;
      document.getElementById('v-badge').className = 'v-badge limit';
      document.getElementById('v-badge').textContent = 'Could not check';
      document.getElementById('v-why').textContent = 'The request did not go through. Check your connection and try again.';
    } finally {
      button.disabled = false; button.textContent = 'Check address';
    }
  });
})();
</script>`;
}

export function home(config) {
  const b = config.baseUrl;
  return layout(config, {
    title: `${config.brand}: an email verification API at $0.00001 a check`,
    description: 'Check whether an email address is deliverable before you send: syntax, MX records, a live SMTP mailbox probe and catch-all detection. $0.00001 a check, or free with a name and company.',
    path: '/',
    body: `
<h1>Is this email address real?</h1>
<p class="lede">One HTTP call checks an address against its live mail server, without sending anything, and tells you whether mail to it would be delivered.</p>
<h2 id="check">Check an address</h2>
${CHECK_FORM(config)}
<div class="cards">
  <div class="card"><div class="price">$0.00001</div><div class="what">per check, email only.<br>$1 covers 100,000 checks.</div><p><code>GET /v1/verify?email=…</code></p></div>
  <div class="card"><div class="price">Free</div><div class="what">when you also send the person's first name, last name and company.</div><p><code>POST /v1/verify/contact</code></p></div>
</div>
<h2 id="try">Try it</h2>
${KEY_FORM}
<pre><code>curl "${h(b)}/v1/verify?email=jane.doe@example.com" \\
  -H "X-Api-Key: $EMAIL_VERIFIER_KEY"</code></pre>
<pre><code>{
  "email": "jane.doe@example.com",
  "result": "deliverable",
  "deliverable": true,
  "reason": "mailbox_exists",
  "checks": { "mx_found": true, "smtp_connected": true, "catch_all": false,
              "disposable": false, "role_account": false, "free_provider": false },
  "cost_usd": 0.00001
}</code></pre>
<h2>What gets checked</h2>
<table>
<tr><th>Syntax</th><td>The address parses the way a sending mail server would read it.</td></tr>
<tr><th>Domain and MX</th><td>The domain exists and publishes mail servers (or a null MX saying it takes no mail).</td></tr>
<tr><th>Mailbox</th><td>A live SMTP conversation with the domain's mail server asks whether the mailbox exists, then stops before any message is sent.</td></tr>
<tr><th>Catch-all</th><td>A second, random address on the same domain tells apart a real mailbox from a server that accepts everything.</td></tr>
<tr><th>Flags</th><td>Disposable domain, role address (<code>info@</code>, <code>sales@</code>), free provider, and a typo suggestion when the domain cannot take mail.</td></tr>
</table>
<p>Four verdicts: <code>deliverable</code>, <code>undeliverable</code>, <code>accept_all</code> and <code>unknown</code>. An <code>unknown</code> is never charged.</p>
<p><a href="/docs">Read the docs</a> · <a href="/pricing">Pricing</a> · <a href="/openapi.json">OpenAPI spec</a></p>`,
  });
}

export function docs(config) {
  const b = h(config.baseUrl);
  return layout(config, {
    title: `API docs · ${config.brand}`,
    description: 'Reference for the email verification API: get a key, check an address for $0.00001, or check it free with a name and company. Parameters, responses, errors and limits.',
    path: '/docs',
    body: `
<h1>API reference</h1>
<p class="lede">Base URL <code>${b}</code>. JSON in, JSON out. Send your key in the <code>X-Api-Key</code> header (or <code>Authorization: Bearer &lt;key&gt;</code>).</p>

<h2 id="keys">Get a key</h2>
<p><code>POST /v1/keys</code>, no key needed. The key is shown once. A new account starts with $${(config.startingCreditMicro / 1e6).toFixed(2)} of credit, once per email address.</p>
<table><tr><th>Body field</th><th>Type</th><th>Notes</th></tr>
<tr><td><code>email</code></td><td>string, required</td><td>The address the key belongs to. Example <code>you@company.com</code></td></tr></table>
<pre><code>curl -X POST ${b}/v1/keys -H "Content-Type: application/json" -d '{"email":"you@company.com"}'</code></pre>
<pre><code>{ "api_key": "ev_…", "key_prefix": "ev_AbCdEfG", "email": "you@company.com", "balance_usd": ${(config.startingCreditMicro / 1e6)} }</code></pre>

<h2 id="account">Account</h2>
<p><code>GET /v1/account</code>, free. Answers <code>200</code> with the balance and rate limit for a valid key and <code>401 {"error":"invalid_api_key"}</code> for any other.</p>
<pre><code>{ "email": "you@company.com", "key_prefix": "ev_AbCdEfG", "balance_usd": 0.09999, "calls_paid": 1, "calls_free": 0,
  "requests_per_minute": ${config.perKeyPerMinute}, "prices": { "verify_usd": 0.00001, "verify_contact_usd": 0 } }</code></pre>

<h2 id="verify">Verify an email: $0.00001</h2>
<p><code>GET /v1/verify?email=…</code> (or <code>POST /v1/verify</code> with a JSON body). Charged only when the answer is a verdict; <code>unknown</code> is free.</p>
<table><tr><th>Parameter</th><th>Type</th><th>Notes</th></tr>
<tr><td><code>email</code></td><td>string, required</td><td>The address to check. Example <code>jane.doe@example.com</code></td></tr>
<tr><td><code>refresh</code></td><td>boolean</td><td><code>true</code> skips the cache and asks the mail server again. Default <code>false</code></td></tr></table>
<pre><code>curl "${b}/v1/verify?email=jane.doe@example.com" -H "X-Api-Key: $KEY"</code></pre>

<h2 id="verify-contact">Verify an email with a name and company: free</h2>
<p><code>POST /v1/verify/contact</code> (or <code>GET</code> with the same query parameters). The same check, at no charge, plus whether the address fits the person and the company.</p>
<table><tr><th>Field</th><th>Type</th><th>Notes</th></tr>
<tr><td><code>email</code></td><td>string, required</td><td>Example <code>jane.doe@acme.com</code></td></tr>
<tr><td><code>first_name</code></td><td>string, required</td><td>Example <code>Jane</code></td></tr>
<tr><td><code>last_name</code></td><td>string, required</td><td>Example <code>Doe</code></td></tr>
<tr><td><code>company</code></td><td>string, required</td><td>Company name or website. Example <code>Acme Inc</code> or <code>acme.com</code></td></tr>
<tr><td><code>refresh</code></td><td>boolean</td><td>As above</td></tr></table>
<pre><code>curl -X POST ${b}/v1/verify/contact -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \\
  -d '{"email":"jane.doe@acme.com","first_name":"Jane","last_name":"Doe","company":"Acme Inc"}'</code></pre>
<p>The answer adds a <code>contact</code> object:</p>
<pre><code>"contact": { "first_name": "Jane", "last_name": "Doe", "company": "Acme Inc",
             "name_match": true, "name_pattern": "{first}.{last}", "company_match": true }</code></pre>

<h2 id="response">The answer</h2>
<table><tr><th>Field</th><th>Meaning</th></tr>
<tr><td><code>result</code></td><td><code>deliverable</code> (the server confirmed the mailbox), <code>undeliverable</code> (it would bounce), <code>accept_all</code> (the domain accepts every address, so the mailbox cannot be confirmed), <code>unknown</code> (no usable answer; not charged)</td></tr>
<tr><td><code>deliverable</code></td><td><code>true</code>, <code>false</code>, or <code>null</code> for accept_all and unknown</td></tr>
<tr><td><code>reason</code></td><td><code>mailbox_exists</code>, <code>mailbox_not_found</code>, <code>mailbox_full</code>, <code>mailbox_disabled</code>, <code>invalid_syntax</code>, <code>domain_not_found</code>, <code>no_mx_records</code>, <code>domain_accepts_no_mail</code>, <code>accept_all</code>, <code>greylisted</code>, <code>temporary_failure</code>, <code>catch_all_unclear</code> (the mailbox was accepted, but the server would not say whether it accepts everything), <code>smtp_blocked</code>, <code>smtp_rejected_unclear</code>, <code>smtp_timeout</code>, <code>smtp_unreachable</code>, <code>dns_error</code></td></tr>
<tr><td><code>checks</code></td><td><code>syntax</code>, <code>domain</code>, <code>mx_found</code>, <code>mx_host</code>, <code>smtp_connected</code>, <code>smtp_code</code>, <code>catch_all</code>, <code>disposable</code>, <code>role_account</code>, <code>free_provider</code></td></tr>
<tr><td><code>did_you_mean</code></td><td>A corrected address when the domain cannot take mail and looks like a typo of a common one, else <code>null</code></td></tr>
<tr><td><code>retry_after</code></td><td>Seconds until we ask the mail server again, when it said to try later, else <code>null</code>. Repeat the call after that to get the new answer</td></tr>
<tr><td><code>cached</code></td><td><code>true</code> when the verdict came from a recent check of the same address</td></tr>
<tr><td><code>cost_usd</code>, <code>balance_usd</code></td><td>What this call cost and what is left. Also in the <code>X-Cost-Usd</code> and <code>X-Balance-Usd</code> headers</td></tr></table>

<h2 id="topup">Top up</h2>
<p>Credit is sold in $${config.topupStepUsd} steps; each $${config.topupStepUsd} is ${stepChecks(config)} checks. <code>POST /v1/topup</code> with <code>{"amount_usd": 15}</code> (a multiple of $${config.topupStepUsd}, from $${config.minTopupUsd} to $${config.maxTopupUsd}) returns a card <code>checkout_url</code>; the quantity can still be changed on that page. The balance is credited with what was paid once the payment clears, and <code>GET /v1/topup/&lt;session_id&gt;</code> reports its status. People can also buy on the <a href="/pricing#top-up">pricing page</a>.</p>
<pre><code>curl -X POST ${b}/v1/topup -H "X-Api-Key: $KEY" -H "Content-Type: application/json" -d '{"amount_usd": 5}'</code></pre>
<pre><code>{ "checkout_url": "https://checkout.stripe.com/c/pay/…", "session_id": "cs_live_…", "amount_usd": 5, "checks": ${stepChecks(config)} }</code></pre>

<h2 id="errors">Errors</h2>
<table><tr><th>Status</th><th><code>error</code></th><th>When</th></tr>
<tr><td>400</td><td><code>missing_email</code>, <code>missing_fields</code>, <code>invalid_email</code>, <code>invalid_parameter</code>, <code>invalid_json</code>, <code>invalid_amount</code></td><td>The request is incomplete. Never charged</td></tr>
<tr><td>401</td><td><code>missing_api_key</code>, <code>invalid_api_key</code></td><td>No key, or not a valid one</td></tr>
<tr><td>402</td><td><code>insufficient_balance</code></td><td>The balance is below $0.00001. The body carries <code>topup_url</code></td></tr>
<tr><td>429</td><td><code>rate_limited</code></td><td>Over the limit; wait <code>Retry-After</code> seconds</td></tr></table>

<h2 id="limits">Limits</h2>
<p>${config.perKeyPerMinute} requests a minute per key on the verify endpoints, ${config.keysPerIpPerHour} new keys an hour per IP address. A check usually answers in 1 to 2 seconds and gives up on a silent mail server after about 20 seconds; a cached verdict answers at once.</p>`,
  });
}

const stepChecks = (config) => Math.round((config.topupStepUsd * 1e6) / config.priceMicro).toLocaleString('en-US');

function BUY_FORM(config) {
  const step = config.topupStepUsd;
  const options = [1, 2, 3, 4, 5, 10, 20, 50, 100]
    .map((n) => n * step)
    .filter((usd) => usd <= config.maxTopupUsd)
    .map((usd) => `<option value="${usd}"${usd === step ? ' selected' : ''}>$${usd}: ${Math.round((usd * 1e6) / config.priceMicro).toLocaleString('en-US')} checks</option>`)
    .join('');
  return `
<form class="key" id="buy-form">
  <input name="key" placeholder="Your API key (ev_…)" required aria-label="API key" autocomplete="off" spellcheck="false">
  <select name="amount" aria-label="Amount">${options}</select>
  <button type="submit">Buy credit</button>
</form>
<p id="buy-error" role="alert" style="color:#b42318;display:none"></p>
<p class="what" style="color:var(--muted);font-size:.9rem">No key yet? <a href="/#try">Get one free</a>, then come back.</p>
<script>
document.getElementById('buy-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = document.getElementById('buy-error');
  err.style.display = 'none';
  const res = await fetch('/v1/topup', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Api-Key': e.target.key.value.trim() }, body: JSON.stringify({ amount_usd: Number(e.target.amount.value) }) });
  const body = await res.json().catch(() => ({}));
  if (res.ok && body.checkout_url) { window.location.href = body.checkout_url; return; }
  err.textContent = body.message || 'Could not start the checkout.';
  err.style.display = 'block';
});
</script>`;
}

export function pricing(config) {
  const credit = (config.startingCreditMicro / 1e6).toFixed(2);
  return layout(config, {
    title: `Pricing · ${config.brand}`,
    description: 'Email verification at $0.00001 a check, pay as you go. Free when you include the person\'s name and company. Unknown answers are never charged.',
    path: '/pricing',
    body: `
<h1>Pricing</h1>
<p class="lede">Pay as you go, in $${config.topupStepUsd} steps. No plan, no subscription.</p>
<table>
<tr><th>Endpoint</th><th>Price</th><th>Notes</th></tr>
<tr><td><code>GET /v1/verify</code><br>email only</td><td><strong>$0.00001</strong> per check</td><td>$1 = 100,000 checks. Charged per verdict: an <code>unknown</code> answer is free</td></tr>
<tr><td><code>POST /v1/verify/contact</code><br>email, first name, last name, company</td><td><strong>$0.00</strong></td><td>Free, within the rate limit</td></tr>
<tr><td><code>GET /v1/account</code></td><td>$0.00</td><td>Balance and usage</td></tr>
<tr><td><code>POST /v1/keys</code></td><td>$0.00</td><td>New accounts start with $${credit} of credit (once per email address)</td></tr>
<tr><td><a href="/#check">Check form</a></td><td>$0.00</td><td>${config.tryPerIpPerDay} checks a day per connection, no key, on the home page</td></tr>
<tr><td>Credit</td><td><strong>$${config.topupStepUsd}</strong> per step</td><td>${stepChecks(config)} checks per $${config.topupStepUsd}; buy $${config.minTopupUsd} to $${config.maxTopupUsd} at a time, by card</td></tr>
</table>
<h2 id="top-up">Buy credit</h2>
<p>Credit is sold in $${config.topupStepUsd} steps: each $${config.topupStepUsd} is <strong>${stepChecks(config)} checks</strong>, up to $${config.maxTopupUsd} at a time. Pay by card; the balance is credited as soon as the payment clears. Credit does not expire. All sales are final; see the <a href="/terms">terms</a>.</p>
${BUY_FORM(config)}
<p>From code: <code>POST /v1/topup</code> with <code>{"amount_usd": 5}</code> returns a checkout link (see the <a href="/docs#topup">docs</a>).</p>
<p>Prices effective 2026-12-09. This page is the price list of record.</p>`,
  });
}

export function terms(config) {
  return layout(config, {
    title: `Terms · ${config.brand}`,
    description: `Terms of service for ${config.brand}.`,
    path: '/terms',
    body: `
<h1>Terms of service</h1>
<p>By requesting a key or calling this API you agree to these terms. ${h(config.brand)} is provided as is and as available, with no warranty of any kind, express or implied, including fitness for a purpose, accuracy, availability or uptime. A verdict is an opinion formed from what a mail server said at one moment; it is not a promise that mail will or will not be delivered, and we are not liable for any loss, direct or indirect, arising from your use of it, from an outage, or from anything else connected with the service. Our total liability for any claim is limited to the amount you paid us in the thirty days before it.</p>
<p>You may not use the service for anything unlawful, to harass anyone, or to evade our limits (for example by creating keys in bulk). We may change prices, limits, features or these terms at any time, and may suspend or close any key, with or without notice or reason. Continued use after a change is acceptance of it.</p>
<p>All payments are final. Credit is not refundable, transferable or exchangeable for cash, in whole or in part, for any reason, including an unused balance, a closed key, or a change to the service. These terms are governed by the laws of the United States and the state in which the operator resides.</p>`,
  });
}

export function privacy(config) {
  return layout(config, {
    title: `Privacy · ${config.brand}`,
    description: `How ${config.brand} handles the data sent to it.`,
    path: '/privacy',
    body: `
<h1>Privacy</h1>
<p>Every email address submitted for verification, and every first name, last name and company submitted with one on the free endpoint, is kept, together with the verdict, what the receiving mail server replied, and the time of the check. By submitting that data you grant us a perpetual, irrevocable, royalty-free right to store, use, combine, analyse and commercialise it for any purpose, including in our other products. We do not promise to delete it, and we do not delete it on request.</p>
<p>The email address on your own account is used to run the account: to identify the key, to send receipts, and to reach you about the service. Card payments are handled by Stripe; we never see or store card numbers. Our servers log request metadata (time, path, status, IP address) to operate and protect the service.</p>
<p>A mailbox check talks to the receiving mail server for the address being checked; nothing is sent to the mailbox and its owner is not contacted. That conversation is often not encrypted. Site analytics are anonymous and cookie-free. Questions${config.contactEmail ? `: <a href="mailto:${h(config.contactEmail)}">${h(config.contactEmail)}</a>` : ' go to the address in the footer'}.</p>`,
  });
}

export function message(config, title, html) {
  return layout(config, { title: `${title} · ${config.brand}`, description: title, path: '/', body: `<h1>${h(title)}</h1>${html}` });
}

export function sitemap(config) {
  const urls = ['/', '/docs', '/pricing', '/terms', '/privacy', '/llms.txt', '/openapi.json'];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${h(config.baseUrl + u)}</loc></url>`).join('\n')}\n</urlset>\n`;
}

export function llms(config) {
  const b = config.baseUrl;
  return `# ${config.brand}

> An email verification API for agents and scripts: checks whether an address is deliverable
> (syntax, DNS/MX, a live SMTP mailbox probe that sends nothing, catch-all detection).
> $0.00001 a check, email only. Free when you also send the person's first name, last name and company.

Base URL: ${b}
Auth: header \`X-Api-Key: <key>\` (or \`Authorization: Bearer <key>\`).

## Get a key (free, no card)

    curl -X POST ${b}/v1/keys -H "Content-Type: application/json" -d '{"email":"you@company.com"}'

The key is shown once. New accounts start with $${(config.startingCreditMicro / 1e6).toFixed(2)} of credit (once per email address).

## Verify an email: $0.00001

    curl "${b}/v1/verify?email=jane.doe@example.com" -H "X-Api-Key: $KEY"

## Verify an email with name and company: free

    curl -X POST ${b}/v1/verify/contact -H "X-Api-Key: $KEY" -H "Content-Type: application/json" \\
      -d '{"email":"jane.doe@acme.com","first_name":"Jane","last_name":"Doe","company":"Acme Inc"}'

Adds \`contact.name_match\`, \`contact.name_pattern\` (e.g. "{first}.{last}") and \`contact.company_match\`.
Names and companies sent here are retained (see ${b}/privacy).

## Reading the answer

- \`result\`: deliverable | undeliverable | accept_all | unknown
- \`deliverable\`: true | false | null
- \`reason\`: mailbox_exists, mailbox_not_found, invalid_syntax, domain_not_found, no_mx_records, accept_all, smtp_blocked, ...
- \`checks\`: mx_found, mx_host, smtp_connected, catch_all, disposable, role_account, free_provider
- \`cost_usd\`, \`balance_usd\` (also headers X-Cost-Usd, X-Balance-Usd)

Send to \`deliverable\`. Never send to \`undeliverable\`. \`accept_all\` cannot be confirmed from outside
(normal for many companies). \`unknown\` is not charged; when \`retry_after\` is a number we are asking the
mail server again by ourselves, so repeat the call after that many seconds.

## Other endpoints

- \`GET /v1/account\`: balance, usage and rate limit (free). 401 for an invalid key.
- \`POST /v1/topup\` {"amount_usd": 5}: card checkout link to add credit. Sold in $${config.topupStepUsd} steps (${stepChecks(config)} checks each), up to $${config.maxTopupUsd}.

## Errors

400 missing/invalid input (free) · 401 missing_api_key / invalid_api_key · 402 insufficient_balance · 429 rate_limited (Retry-After)

## Docs

- [API reference](${b}/docs)
- [Pricing](${b}/pricing)
- [OpenAPI](${b}/openapi.json)
- [Terms](${b}/terms) · [Privacy](${b}/privacy)
`;
}

export function openapi(config) {
  const checks = {
    type: 'object',
    properties: Object.fromEntries([
      ['syntax', 'boolean'], ['domain', 'string'], ['mx_found', 'boolean'], ['mx_host', 'string'],
      ['smtp_connected', 'boolean'], ['smtp_code', 'integer'], ['catch_all', 'boolean'],
      ['disposable', 'boolean'], ['role_account', 'boolean'], ['free_provider', 'boolean'],
    ].map(([k, t]) => [k, { type: [t, 'null'] }])),
  };
  const verification = {
    type: 'object',
    required: ['email', 'result', 'deliverable', 'reason', 'checks', 'cost_usd'],
    properties: {
      email: { type: 'string', example: 'jane.doe@example.com' },
      result: { type: 'string', enum: ['deliverable', 'undeliverable', 'accept_all', 'unknown'] },
      deliverable: { type: ['boolean', 'null'] },
      reason: { type: 'string', example: 'mailbox_exists' },
      explanation: { type: 'string' },
      checks,
      did_you_mean: { type: ['string', 'null'] },
      retry_after: { type: ['integer', 'null'], description: 'Seconds until we ask the mail server again, when it said to try later.' },
      cached: { type: 'boolean' },
      checked_at: { type: 'string', format: 'date-time' },
      cost_usd: { type: 'number', example: 0.00001 },
      balance_usd: { type: 'number', example: 0.09999 },
    },
  };
  const error = { type: 'object', properties: { error: { type: 'string' }, message: { type: 'string' } } };
  const errors = {
    400: { description: 'Missing or invalid input. Not charged.', content: { 'application/json': { schema: error } } },
    401: { description: 'Missing or invalid API key.', content: { 'application/json': { schema: error } } },
    429: { description: 'Rate limited; see Retry-After.', content: { 'application/json': { schema: error } } },
  };
  const contactBody = {
    type: 'object',
    required: ['email', 'first_name', 'last_name', 'company'],
    properties: {
      email: { type: 'string', example: 'jane.doe@acme.com' },
      first_name: { type: 'string', example: 'Jane' },
      last_name: { type: 'string', example: 'Doe' },
      company: { type: 'string', example: 'Acme Inc', description: 'Company name or website' },
      refresh: { type: 'boolean', default: false },
    },
  };
  return {
    openapi: '3.1.0',
    info: {
      title: `${config.brand} API`,
      version: '1.0.0',
      description: 'Check whether an email address is deliverable: syntax, DNS/MX, a live SMTP mailbox probe and catch-all detection.',
      license: { name: 'Apache-2.0', identifier: 'Apache-2.0' },
    },
    servers: [{ url: config.baseUrl }],
    components: {
      securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' } },
      schemas: { Verification: verification, Error: error },
    },
    security: [{ apiKey: [] }],
    paths: {
      '/v1/keys': {
        post: {
          operationId: 'createKey', summary: 'Create an API key (free)', security: [],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['email'], properties: { email: { type: 'string', example: 'you@company.com' } } } } } },
          responses: { 201: { description: 'The new key, shown once.' }, 400: errors[400], 429: errors[429] },
        },
      },
      '/v1/account': {
        get: { operationId: 'getAccount', summary: 'Balance, usage and rate limit (free)', responses: { 200: { description: 'The account.' }, 401: errors[401] } },
      },
      '/v1/verify': {
        get: {
          operationId: 'verifyEmail',
          summary: 'Verify an email address ($0.00001 per verdict; unknown is free)',
          parameters: [
            { name: 'email', in: 'query', required: true, schema: { type: 'string' }, example: 'jane.doe@example.com' },
            { name: 'refresh', in: 'query', required: false, schema: { type: 'boolean', default: false } },
          ],
          responses: {
            200: { description: 'The verdict.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Verification' } } } },
            ...errors,
            402: { description: 'Balance below the price of one check.', content: { 'application/json': { schema: error } } },
          },
        },
      },
      '/v1/verify/contact': {
        post: {
          operationId: 'verifyContact',
          summary: 'Verify an email address with the person\'s name and company (free)',
          requestBody: { required: true, content: { 'application/json': { schema: contactBody } } },
          responses: {
            200: {
              description: 'The verdict plus name and company signals.',
              content: { 'application/json': { schema: { allOf: [{ $ref: '#/components/schemas/Verification' }, { type: 'object', properties: { contact: { type: 'object', properties: { name_match: { type: 'boolean' }, name_pattern: { type: ['string', 'null'] }, company_match: { type: ['boolean', 'null'] } } } } }] } } },
            },
            ...errors,
          },
        },
      },
      '/v1/topup': {
        post: {
          operationId: 'createTopup', summary: 'Start a card top-up, in $5 steps',
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { amount_usd: { type: 'integer', multipleOf: config.topupStepUsd, minimum: config.minTopupUsd, maximum: config.maxTopupUsd, default: config.topupStepUsd } } } } } },
          responses: { 201: { description: 'checkout_url to pay at.' }, 503: { description: 'Top-ups not enabled.' } },
        },
      },
    },
  };
}
