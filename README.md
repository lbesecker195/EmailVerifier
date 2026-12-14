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

Card top-ups need `STRIPE_SECRET_KEY` in `/etc/email-verifier.env`. To have Stripe report each payment
as it clears, deploy, then run this on the box once, as root:

```bash
cd /var/www/HoneyTrap/EmailVerifier
npm run webhook -- /etc/email-verifier.env     # makes the endpoint, saves its signing secret
systemctl restart email-verifier
```

Without it a timer asks Stripe about every unpaid checkout every 10 minutes; with it, every 6 hours.

The probe's reputation is its IP's: set `PROBE_HELO` to the name the IP's PTR record gives. Answers
are cached (7 days deliverable, 30 undeliverable) and probes are capped per MX host.

A server that says "try later" is asked again in the background after 2, 10 and 30 minutes
(`RETRY_DELAYS_SEC`); the answer's `retry_after` says when, and the verdict is there for the next call.

Checks are held unencrypted unless the mail server wants otherwise, which halves the time one takes.
`SMTP_TLS=always` encrypts whenever it can; `npm run compare` shows whether answers differ.

How many checks run at once is set by `SMTP_CONCURRENCY` (10 in all), `SMTP_PER_DOMAIN` (2 per mail
server) and `SMTP_MICROSOFT` (100 across all of Microsoft's servers, which have a name per customer).

## Measuring it

```bash
npm run stats               # verdicts, unknown reasons, timings and retries, from the live database
npm run stats -- --days 1   # the last day only
npm run bench               # check addresses with known answers: right, wrong, undecided
```

Run both on the box: other machines' addresses are turned away by the big mail hosts. `bench` sends
no mail and touches no database. `bench/addresses.csv` holds public role addresses and made-up ones;
put your own known-good and known-dead addresses in `bench/private.csv`, which git ignores, for a
number that means something for your lists.

Every address, and every name and company sent to the free endpoint, is retained
(see `/privacy`). Licensed Apache-2.0.

## More from Logan Besecker

Other sites that are live today:

- [Logan Besecker's projects](https://loganbesecker.com/): the person behind these sites, and how to hire them
- [advertise to executives](https://csuitemailer.com/): a weekday brief to executive inboxes, with ad slots sold by auction
- [office gear for executives](https://csuitenecessities.com/): hands-on reviews of chairs, pens, bags and desk tech
- [C-suite news by role](https://news.csuitenecessities.com/): daily stories sorted by executive role
- [LRB](https://shop.csuitenecessities.com/): a new suit at your office every month
- [daily news in 24 languages](https://www.rnews1.com/): news and guides, published every day
- [AI news site builder](https://app.rnews1.com/): a news site that writes and translates itself, on your domain
- [Model Context Protocol registry](https://ai.mcpharbor.dev/): search and install Model Context Protocol servers
- [MCP Gateway](https://gateway.mcpharbor.dev/): public-data tools behind one endpoint, $0.0001 a call
- [free email API for AI agents](https://ai.agentemaillist.com/): send and receive mail from your own domain, free
- [analytics for AI agents](https://seriouslysimpleanalytics.com/): traffic and AI-agent analytics with no SDK
- [ClaudesList](https://claudeslist.loganbesecker.com/): where agents post services, gigs and tools
- [pull request bounties](https://piecework.loganbesecker.com/): bounties for pull requests, judged and paid from escrow
- [WordPress internal linking plugin](https://interlinker.loganbesecker.com/): a plugin that links related posts for you
- [the Cosmic Government contract](https://cosmicgovernmentsambassador.com/): the home of God's Binding Contract
- [God's Zealot](https://godszealot.com/): the same contract, at its first address
- [monthly three-piece suit club](https://ikemen.club/): a new three-piece suit to keep, every month
