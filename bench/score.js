import crypto from 'node:crypto';

const VERDICTS = new Set(['deliverable', 'undeliverable', 'accept_all']);

/** "address,expected" lines to [{ email, expected }]; "*" becomes a made-up name. */
export function parseList(text) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((line) => {
    const [address, expected] = line.split(',').map((s) => s.trim());
    if (!VERDICTS.has(expected)) throw new Error(`bad line: ${line}`);
    return { email: address.replace(/^\*@/, () => `no.such.person.${crypto.randomBytes(4).toString('hex')}@`), expected };
  });
}

/** How an answer compares with the truth. Owning up to not knowing is undecided, not wrong. */
export function score(expected, result) {
  if (result === expected) return 'right';
  return result === 'unknown' || result === 'accept_all' ? 'undecided' : 'wrong';
}
