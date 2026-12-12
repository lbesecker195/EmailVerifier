# `test`

The tests, for Node's own runner. Run them with `npm test`; they talk to a fake
mail server, never a real one.

- `accuracy.test.js`: Tests how server replies become verdicts, above all for
  domains that accept everything.
- `api.test.js`: Tests the API: keys, checks, prices and errors.
- `billing.test.js`: Tests that a top-up is credited exactly once.
- `helpers.js`: The fake mail server and resolver the tests use.
- `try.test.js`: Tests the daily allowance for checks made without a key.
- `unit.test.js`: Tests the small parts: address parsing, typo suggestions, name
  patterns.

## See it live

- [email verification API docs](https://emailverifier.loganbesecker.com/docs): every endpoint and answer
- [llms.txt](https://emailverifier.loganbesecker.com/llms.txt): the same API, for agents
