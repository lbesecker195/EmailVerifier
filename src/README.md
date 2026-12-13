# `src`

The service. A request enters through `app.js`; `verify.js` decides the verdict,
using `address.js` for syntax and `smtp.js` to talk to the mail server.

- `address.js`: Parses an address the way a mail server would accept it, and
  suggests fixes for common typos.
- `analytics.js`: Usage reports to Seriously Simple Analytics, sent without
  waiting for an answer.
- `app.js`: Routes requests: checks, keys, balances and pages.
- `billing.js`: API keys, and top-ups through Stripe.
- `config.js`: Reads every setting from the environment.
- `contact.js`: Compares a person's name and company with the address given for
  them.
- `db.js`: The SQLite database: keys, balances and cached verdicts.
- `limits.js`: Rate limits, and limits on how many checks run at once.
- `lists.js`: Small hand-kept lists, such as popular and throwaway mail domains.
- `pages.js`: Public pages: home, docs, pricing, terms, privacy, llms.txt,
  OpenAPI.
- `smtp.js`: Holds the conversation with a mail server, and reads its replies.
- `verify.js`: Works out the verdict on an address, and asks again later when a
  server says to.

## See it live

- [API reference](https://emailverifier.loganbesecker.com/docs): every endpoint and answer
- [email verification API](https://emailverifier.loganbesecker.com/): try a check in the browser
- [OpenAPI spec](https://emailverifier.loganbesecker.com/openapi.json): the API, described for machines
