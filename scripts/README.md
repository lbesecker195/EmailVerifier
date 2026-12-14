# `scripts`

Reports and settings for the live database.

- `limit.js`: Shows or sets one account's own rate limit. Run it with
  `npm run limit`. On the server, run it as the `verifier` user with `DB_PATH` set.
- `stats.js`: Prints verdicts, reasons for unknowns, timings and retries. Run it
  with `npm run stats`.
- `stripe-webhook.js`: Creates the Stripe webhook that reports paid top-ups, and
  saves its signing secret. Run it with `npm run webhook`.

## See it live

- [email verification pricing](https://emailverifier.loganbesecker.com/pricing): what a verdict costs
- [catch-all email checker](https://emailverifier.loganbesecker.com/): try a check in the browser
