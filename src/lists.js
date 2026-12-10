/**
 * Small, hand-kept lists. They only set flags on an answer; none of them decides
 * whether a mailbox exists — the SMTP probe does that.
 */

export const FREE_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.ca', 'yahoo.fr', 'yahoo.de',
  'yahoo.co.in', 'yahoo.com.au', 'ymail.com', 'rocketmail.com', 'hotmail.com', 'hotmail.co.uk',
  'hotmail.fr', 'hotmail.de', 'hotmail.it', 'outlook.com', 'outlook.fr', 'outlook.de', 'live.com',
  'live.co.uk', 'msn.com', 'passport.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'aim.com',
  'protonmail.com', 'proton.me', 'pm.me', 'gmx.com', 'gmx.net', 'gmx.de', 'web.de', 'mail.com',
  'yandex.com', 'yandex.ru', 'mail.ru', 'bk.ru', 'inbox.ru', 'list.ru', 'zoho.com', 'zohomail.com',
  'fastmail.com', 'fastmail.fm', 'hushmail.com', 'tutanota.com', 'tuta.io', 'qq.com', '163.com',
  '126.com', 'sina.com', 'naver.com', 'daum.net', 'hanmail.net', 'comcast.net', 'verizon.net',
  'att.net', 'sbcglobal.net', 'bellsouth.net', 'cox.net', 'charter.net', 'earthlink.net',
  'optonline.net', 'btinternet.com', 'sky.com', 'virginmedia.com', 'orange.fr', 'free.fr',
  'laposte.net', 'sfr.fr', 'libero.it', 'virgilio.it', 't-online.de', 'seznam.cz', 'wp.pl',
  'o2.pl', 'interia.pl', 'rediffmail.com', 'uol.com.br', 'bol.com.br', 'terra.com.br',
]);

export const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com', 'anonaddy.me',
  'burnermail.io', 'byom.de', 'discard.email', 'disposableemailaddresses.com', 'dispostable.com',
  'dropmail.me', 'emailondeck.com', 'fakeinbox.com', 'fakemail.net', 'getairmail.com',
  'getnada.com', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info',
  'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com', 'grr.la', 'harakirimail.com',
  'inboxbear.com', 'incognitomail.org', 'jetable.org', 'mail-temp.com', 'mail.tm', 'mailcatch.com',
  'maildrop.cc', 'mailinator.com', 'mailinator.net', 'mailinator2.com', 'mailnesia.com',
  'mailsac.com', 'mailtemp.net', 'mintemail.com', 'moakt.com', 'mohmal.com', 'mytemp.email',
  'nada.email', 'nowmymail.com', 'sharklasers.com', 'spam4.me', 'spamgourmet.com', 'spambox.us',
  'spamex.com', 'temp-mail.io', 'temp-mail.org', 'tempail.com', 'tempinbox.com', 'tempmail.com',
  'tempmail.dev', 'tempmail.net', 'tempmailo.com', 'tempr.email', 'throwawaymail.com',
  'trashmail.com', 'trashmail.de', 'trashmail.net', 'trbvm.com', 'yopmail.com', 'yopmail.fr',
  'yopmail.net', 'emailfake.com', 'fexpost.com', 'fexbox.org', 'mailpoof.com', 'linshiyouxiang.net',
  'tmail.ws', 'tmpmail.org', 'tmpmail.net', 'mail7.io', 'inboxkitten.com', 'mailforspam.com',
  'spamdecoy.net', 'mvrht.net', 'wegwerfmail.de', 'wegwerfmail.net', 'einrot.com', 'cuvox.de',
  'armyspy.com', 'dayrep.com', 'fleckens.hu', 'gustr.com', 'jourrapide.com', 'rhyta.com',
  'superrito.com', 'teleworm.us', 'pokemail.net', 'mailexpire.com', 'tempemail.net',
  'emltmp.com', 'firemailbox.club', 'minuteinbox.com', 'crazymailing.com', 'luxusmail.org',
]);

/** Local parts that reach a team or a system rather than one person. */
export const ROLE_LOCALS = new Set([
  'abuse', 'accounting', 'accounts', 'admin', 'administrator', 'all', 'billing', 'careers',
  'ceo', 'compliance', 'contact', 'contactus', 'customerservice', 'customer.service', 'dev',
  'devnull', 'dmarc', 'enquiries', 'events', 'feedback', 'finance', 'hello', 'help', 'helpdesk',
  'hi', 'hostmaster', 'hr', 'info', 'inquiries', 'investor', 'investors', 'it', 'jobs', 'legal',
  'mail', 'mailer-daemon', 'marketing', 'media', 'news', 'newsletter', 'no-reply', 'noc',
  'noreply', 'do-not-reply', 'donotreply', 'office', 'ops', 'orders', 'partners', 'payments',
  'postmaster', 'press', 'privacy', 'purchasing', 'recruiting', 'recruitment', 'reservations',
  'root', 'sales', 'security', 'service', 'services', 'shop', 'staff', 'subscribe', 'support',
  'sysadmin', 'team', 'tech', 'test', 'unsubscribe', 'webmaster', 'welcome', 'www',
]);

/** Domains people mistype most; a near miss of one of these earns a suggestion. */
export const POPULAR_DOMAINS = [
  'gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'aol.com', 'live.com',
  'msn.com', 'me.com', 'mac.com', 'googlemail.com', 'protonmail.com', 'proton.me', 'gmx.com',
  'yandex.com', 'mail.com', 'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net',
  'hotmail.co.uk', 'yahoo.co.uk', 'btinternet.com',
];

/** True when the domain, or any parent of it, is on the list. */
export function onList(list, domain) {
  let d = domain;
  while (d.includes('.')) {
    if (list.has(d)) return true;
    d = d.slice(d.indexOf('.') + 1);
  }
  return false;
}
