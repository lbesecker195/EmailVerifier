import { baseLocal } from './address.js';

const SUFFIXES = new Set([
  'inc', 'incorporated', 'llc', 'llp', 'lp', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company',
  'group', 'holdings', 'holding', 'plc', 'gmbh', 'ag', 'sa', 'sas', 'bv', 'nv', 'srl', 'spa', 'pty',
  'the', 'and', 'of', 'oy', 'ab', 'as', 'kk', 'pc', 'pllc',
]);
const SECOND_LEVEL = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.in', 'co.za',
  'com.br', 'com.mx', 'com.sg', 'com.hk', 'com.cn', 'com.tr', 'com.ar', 'co.kr', 'co.il', 'com.my',
]);

/** "José-Luis " -> "joseluis"; letters and digits only. */
export function squash(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function tokens(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Which common corporate pattern the local part follows, given the person's name.
 * Returns a template such as "{first}.{last}" or "{f}{last}", or null.
 */
export function namePattern(local, firstName, lastName) {
  const l = baseLocal(local).toLowerCase();
  const firsts = [...new Set([squash(firstName), tokens(firstName)[0]].filter(Boolean))];
  const lasts = [...new Set([squash(lastName), tokens(lastName).at(-1)].filter(Boolean))];
  for (const first of firsts) {
    for (const last of lasts) {
      const f = first[0];
      const ll = last[0];
      const candidates = [];
      for (const sep of ['.', '_', '-', '']) {
        candidates.push([`${first}${sep}${last}`, `{first}${sep}{last}`]);
        candidates.push([`${last}${sep}${first}`, `{last}${sep}{first}`]);
        candidates.push([`${f}${sep}${last}`, `{f}${sep}{last}`]);
        candidates.push([`${first}${sep}${ll}`, `{first}${sep}{l}`]);
        candidates.push([`${last}${sep}${f}`, `{last}${sep}{f}`]);
      }
      candidates.push([`${f}${ll}`, '{f}{l}'], [first, '{first}'], [last, '{last}']);
      for (const [value, template] of candidates) if (l === value) return template;
    }
  }
  return null;
}

/** The name a domain was registered under: "mail.acme.co.uk" -> "acme". */
export function domainLabel(domain) {
  const labels = domain.split('.');
  const tail = labels.slice(-2).join('.');
  const label = SECOND_LEVEL.has(tail) && labels.length >= 3 ? labels[labels.length - 3] : labels[labels.length - 2];
  return label.replace(/-/g, '');
}

/**
 * Whether the address's domain plausibly belongs to the named company.
 * true / false, or null when the company name gives nothing to compare.
 */
export function companyMatches(domain, company) {
  const raw = String(company || '').trim().toLowerCase();
  if (!raw) return null;
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(raw.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, ''))) {
    const given = raw.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
    return domain === given || domain.endsWith(`.${given}`) || domainLabel(domain) === domainLabel(given);
  }
  const words = tokens(company).filter((t) => !SUFFIXES.has(t));
  if (!words.length) return null;
  const label = domainLabel(domain);
  const joined = words.join('');
  const initials = words.length >= 2 ? words.map((w) => w[0]).join('') : null;
  if (label === joined || label === words[0]) return true;
  if (joined.length >= 4 && label.length >= 4 && (label.startsWith(joined) || joined.startsWith(label))) return true;
  if (initials && label === initials) return true;
  if (words[0].length >= 4 && label.includes(words[0])) return true;
  return false;
}

/** Everything the free contact endpoint adds to a verification answer. */
export function contactSignals({ local, domain, firstName, lastName, company, freeProvider }) {
  const pattern = namePattern(local, firstName, lastName);
  const companyMatch = freeProvider ? false : companyMatches(domain, company);
  return {
    first_name: firstName,
    last_name: lastName,
    company,
    name_match: pattern !== null,
    name_pattern: pattern,
    company_match: companyMatch,
  };
}
