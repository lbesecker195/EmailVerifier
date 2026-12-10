import { domainToASCII } from 'node:url';
import { POPULAR_DOMAINS } from './lists.js';

const LOCAL_ATOM = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Parse an address the way a sending MTA would accept it in practice: a dot-atom
 * local part and a hostname domain. Quoted local parts and IP literals are refused;
 * almost nothing real uses them and no mailbox host verifies them.
 *
 * Returns { ok: true, email, local, domain } or { ok: false, reason }.
 */
export function parseAddress(input) {
  if (typeof input !== 'string') return { ok: false, reason: 'invalid_syntax' };
  const raw = input.trim();
  if (!raw || raw.length > 254) return { ok: false, reason: 'invalid_syntax' };
  const at = raw.lastIndexOf('@');
  if (at < 1 || at === raw.length - 1) return { ok: false, reason: 'invalid_syntax' };
  const local = raw.slice(0, at);
  const rawDomain = raw.slice(at + 1).replace(/\.$/, '');
  if (local.length > 64 || !LOCAL_ATOM.test(local)) return { ok: false, reason: 'invalid_syntax' };
  if (rawDomain.startsWith('[')) return { ok: false, reason: 'invalid_syntax' };

  const domain = domainToASCII(rawDomain.toLowerCase());
  if (!domain || domain.length > 253) return { ok: false, reason: 'invalid_syntax' };
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return { ok: false, reason: 'invalid_syntax' };
  const tld = labels[labels.length - 1];
  if (/^[0-9]+$/.test(tld)) return { ok: false, reason: 'invalid_syntax' };

  return { ok: true, email: `${local.toLowerCase()}@${domain}`, local: local.toLowerCase(), domain };
}

/** Local part without a "+tag" sub-address. */
export function baseLocal(local) {
  const plus = local.indexOf('+');
  return plus > 0 ? local.slice(0, plus) : local;
}

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      // Adjacent transposition counts as one edit ("gmial" -> "gmail").
      diag = tmp;
    }
  }
  let d = prev[b.length];
  if (d === 2 && a.length === b.length) {
    const diffs = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffs.push(i);
    if (diffs.length === 2 && diffs[1] === diffs[0] + 1 && a[diffs[0]] === b[diffs[1]] && a[diffs[1]] === b[diffs[0]]) d = 1;
  }
  return d;
}

/** "jane@gmial.com" -> "jane@gmail.com"; null when the domain is fine or unlike any common one. */
export function suggestion(local, domain) {
  if (POPULAR_DOMAINS.includes(domain)) return null;
  let best = null;
  for (const candidate of POPULAR_DOMAINS) {
    const d = distance(domain, candidate);
    if (d >= 1 && d <= (candidate.length > 8 ? 2 : 1) && (!best || d < best.d)) best = { candidate, d };
  }
  return best ? `${local}@${best.candidate}` : null;
}
