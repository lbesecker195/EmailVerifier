# Email Verifier

A small JSON API that says whether an email address is deliverable. It checks syntax, DNS/MX, then
holds a live SMTP conversation with the domain's mail server (EHLO, MAIL FROM, RCPT TO, plus a
random address for catch-all detection) and quits before DATA. Nothing is ever sent.

| Endpoint | Price |
|---|---|
| `GET /v1/verify?email=` | $0.00001 per verdict (`unknown` is free) |
| `POST /v1/verify/contact` with `email`, `first_name`, `last_name`, `company` | free |
| `POST /v1/keys`, `GET /v1/account` | free |

Zero dependencies: Node 22.5+, `node:sqlite`, `node:dns`, raw sockets.

```bash
npm test
PORT=4050 npm start          # http://localhost:4050
```

Deploy: `deploy/deploy.sh --domain <host> --email <le-contact>` rsyncs to the box and runs
`deploy/install.sh` (own user, unit, nginx site, port 4110; installs no packages).

The probe's reputation is its IP's: set `PROBE_HELO` to the name the IP's PTR record gives. Answers
are cached (7 days deliverable, 30 undeliverable) and probes are capped per MX host.

A server that says "try later" is asked again in the background after 2, 10 and 30 minutes
(`RETRY_DELAYS_SEC`); the answer's `retry_after` says when, and the verdict is there for the next call.

Every address, and every name and company sent to the free endpoint, is retained
(see `/privacy`). Licensed Apache-2.0.
