# `bench`

Measures how often the verifier is right, against addresses whose true answer is
known. Run it on the server: big mail hosts turn other machines away.

- `addresses.csv`: The addresses and the answer each one should get.
- `compare.js`: Check the same addresses encrypted and not, and report any
  answer that differs.
- `run.js`: Check addresses whose true answer is known and report how often the
  verifier gets them right.
- `score.js`: Reads the address list and scores the answers.

## See it live

- [Email Verifier](https://emailverifier.loganbesecker.com/): try a check in the browser
- [email verification pricing](https://emailverifier.loganbesecker.com/pricing): what a verdict costs
