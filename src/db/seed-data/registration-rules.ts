/**
 * db/seed-data/registration-rules.ts — the 21 `pattern_rules` rows migration `008` adds.
 *
 * Edit live rules with `ss3 pattern-rule`; this is only the seed. Patterns are compiled without flags
 * and tested against trimmed, lower-cased input.
 */

/** Which input a rule is tested against. */
export type PatternTarget = 'email' | 'username';

/** Whether a rule says spam (suppressed by the email allow-list) or undeliverable (never). */
export type PatternPurpose = 'spam' | 'validity';

/** One seeded rule. */
export interface SeedPatternRule {
  slug: string;
  target: PatternTarget;
  purpose: PatternPurpose;
  pattern: string;
  score: number;
  description: string;
  examples: { match: string[]; noMatch: string[] };
}

/** The score levels the rules use. */
export const RULE_SCORES = { strong: 3.0, moderate: 2.0, weak: 1.0 } as const;

/** A literal escaped for use inside a pattern. */
function escapeForPattern(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** An address ending in any of the domains, on a word boundary, so subdomains match too. */
function domainSuffixPattern(domains: readonly string[]): string {
  return `\\b(${domains.map(escapeForPattern).join('|')})$`;
}

/** An address whose entire domain is one of the domains. */
function exactDomainPattern(domains: readonly string[]): string {
  return `@(${domains.map(escapeForPattern).join('|')})$`;
}

export const REGISTRATION_SEED_RULES: readonly SeedPatternRule[] = [
  {
    slug: 'dotted-local-part-edge',
    target: 'email',
    purpose: 'validity',
    pattern: '(^\\.|\\.@)',
    score: RULE_SCORES.strong,
    description: 'Local part starts or ends with a dot, so the address cannot receive mail',
    examples: {
      match: ['a.b.d.e.f.g.@gmail.com', 'abc.d12.345.@gmail.com', '.x7abcde@example.site'],
      noMatch: ['a.b.c.d.e.f@gmail.com', 'john.smith@example.com', 'john@mail.example.com'],
    },
  },
  {
    slug: 'known-bad-domain-suffixes',
    target: 'email',
    purpose: 'spam',
    pattern: domainSuffixPattern([
      'welcometotijuana.com',
      'test.com',
      'fxdan.com',
      'thrah.com',
      'kranso.com',
      'travel-e-store.com',
      'bouyee.com',
      'oueue.com',
      'jsafes.com',
      'wpstep.com',
      'wpengine.com',
      'wordpress.com',
      'graniteloom.com',
      'wiltors.com',
      'yzoms.com',
      'thepiratebay.org',
      'wordpress.org',
      'elyquin.org',
      'ubalbinki.pl',
      'grumm.pl',
      'baupo.pl',
      'mailtech.ro',
      'anonmails.de',
      'koiot.de',
      'candy96.fun',
      'gvozdvkedah.fun',
      'mailmenot.io',
      'eloymail.top',
      'andreydildos.online',
      'skywardhub.online',
      'akukayaraya.online',
      'livethebest.shop',
    ]),
    score: RULE_SCORES.strong,
    description: 'Known bad domain, or a subdomain of one',
    examples: {
      match: [
        'bot@thrah.com',
        'bot@c.welcometotijuana.com',
        'bot@grumm.pl',
        'bot@mailmenot.io',
        'bot@livethebest.shop',
      ],
      noMatch: ['person@gmail.com', 'person@notthrah.com', 'person@thrah.com.au'],
    },
  },
  {
    slug: 'known-bad-exact-domains',
    target: 'email',
    purpose: 'spam',
    pattern: exactDomainPattern(['seo-ul.store']),
    score: RULE_SCORES.strong,
    description: 'Known bad domain (exact)',
    examples: { match: ['bot@seo-ul.store'], noMatch: ['bot@mail.seo-ul.store'] },
  },
  {
    slug: 'mail-tm-domains',
    target: 'email',
    purpose: 'spam',
    pattern: exactDomainPattern(['airsworld.net', '2200freefonts.com', 'freesourcecodes.com']),
    score: RULE_SCORES.strong,
    description: 'Aged domains fronting mail.tm disposable mailboxes',
    examples: {
      match: ['bot@airsworld.net', 'bot@freesourcecodes.com'],
      noMatch: ['bot@mail.airsworld.net', 'person@freefonts.com'],
    },
  },
  {
    slug: 'five-letter-domain-pool',
    target: 'email',
    purpose: 'spam',
    pattern: exactDomainPattern([
      'wuuvo.com',
      'kzccv.com',
      'dcctb.com',
      'bheps.com',
      'qiott.com',
      'icznn.com',
      'ezztt.com',
      'ovout.com',
      'jybra.com',
      'evvgo.com',
      'cwtaa.com',
      'comsb.com',
      'coswz.com',
      'sdemo.com',
      'desry.com',
      'tmmbt.com',
      'tcwlm.com',
      'cazlp.com',
      'vsooc.com',
      'wwjmp.com',
      'yevme.com',
      'nezid.com',
    ]),
    score: RULE_SCORES.strong,
    description: 'Rotating pool of five-letter throwaway .com domains',
    examples: {
      match: ['bot@wuuvo.com', 'bot@nezid.com'],
      noMatch: ['person@telia.com', 'person@naver.com', 'person@pobox.com'],
    },
  },
  {
    slug: 'tobu-wedding-subdomains',
    target: 'email',
    purpose: 'spam',
    pattern: '@\\w+\\.tobu-wedding\\.com$',
    score: RULE_SCORES.strong,
    description: 'Subdomain of tobu-wedding.com',
    examples: { match: ['foo@s1rx1.tobu-wedding.com'], noMatch: ['foo@tobu-wedding.com'] },
  },
  {
    slug: 'obviously-fake-local-part',
    target: 'email',
    purpose: 'spam',
    pattern: '^(wp-backups?|test|admin)[0-9.]*@(test|gmail|icloud|outlook|yahoo)\\.com',
    score: RULE_SCORES.strong,
    description: 'test / admin / wp-backup local part at a big free provider',
    examples: {
      match: ['test@gmail.com', 'wp-backup2@outlook.com', 'admin1.2@yahoo.com'],
      noMatch: ['tester@gmail.com', 'admin@gmailxcom.net'],
    },
  },
  {
    slug: 'xyz-shop',
    target: 'email',
    purpose: 'spam',
    pattern: 'xyz\\.shop$',
    score: RULE_SCORES.strong,
    description: 'Domain ending xyz.shop',
    examples: { match: ['bot@xyz.shop', 'bot@fooxyz.shop'], noMatch: ['person@xyz.shopping'] },
  },
  {
    slug: 'xyz-campaign-domains',
    target: 'email',
    purpose: 'spam',
    pattern: '(vexaluno|pay|wp3|leantechy|streamboost|linktek|bestvpsfor)\\.xyz$',
    score: RULE_SCORES.strong,
    description: 'Campaign .xyz domains, including any name ending in one (e.g. skypaypay.xyz)',
    examples: { match: ['bot@skypaypay.xyz', 'bot@wp3.xyz'], noMatch: ['person@example.xyz'] },
  },
  {
    slug: 'disposable-mail-providers',
    target: 'email',
    purpose: 'spam',
    pattern:
      '@([a-z0-9-]+\\.)*(etramay|tempr|mailinator|guerrillamail|yopmail|sharklasers|dispostable|trashmail|getnada|throwawaymail|maildrop|mohmal|fakeinbox|temp-mail|tempmail|jerkoffmail|moakt|emailondeck|mintemail|welcometotijuana|10minutemail|1secmail)\\.[a-z]+$',
    score: RULE_SCORES.strong,
    description: 'Disposable / throwaway mail provider, subdomain-tolerant',
    examples: {
      match: ['bot@mailinator.com', 'bot@mail.yopmail.fr'],
      noMatch: ['person@gmail.com', 'person@notmailinator.com'],
    },
  },
  {
    slug: 'subdomain-cheap-tld',
    target: 'email',
    purpose: 'spam',
    pattern:
      '@([a-z0-9-]+\\.){2,}(online|shop|top|xyz|fun|store|site|click|sbs|cyou|rest|icu|link|monster|buzz|life|live|website|space|fit|bond|lol|makeup|quest|beauty|mom|cc|guru|pro|club|art|work|world|cfd|best|surf|beer|singles|pics|golf|support|cv|one|digital|center|today|christmas|tattoo|help|codes|cloud|info)$',
    score: RULE_SCORES.strong,
    description: 'Subdomained address on a cheap / disposable TLD',
    examples: {
      match: ['bot@a1b2.example.online', 'bot@a1b2.example.cc', 'bot@a1b2.example.sbs'],
      noMatch: ['person@example.rest', 'person@example.xyz'],
    },
  },
  {
    slug: 'qq-numeric-address',
    target: 'email',
    purpose: 'spam',
    pattern: '^[0-9]+@qq\\.com',
    score: RULE_SCORES.moderate,
    description: 'All-digit qq.com address',
    examples: { match: ['123456789@qq.com'], noMatch: ['person@qq.com'] },
  },
  {
    slug: 'digit-run-local-part',
    target: 'email',
    purpose: 'spam',
    pattern: '^[0-9]{6,}[a-z]{1,4}@',
    score: RULE_SCORES.moderate,
    description: 'Local part is a long digit run with a short letter tail',
    examples: {
      match: ['0000000ab@gmail.com', '1234567cd@gmail.com'],
      noMatch: ['12345ab@gmail.com', 'john1990@gmail.com'],
    },
  },
  {
    slug: 'name-digits-consonants',
    target: 'email',
    purpose: 'spam',
    pattern: '^[a-z]{4,}[0-9]{3,5}[bcdfghjklmnpqrstvwxz]{3,4}[0-9]?@',
    score: RULE_SCORES.moderate,
    description: 'Name, digits, then a random consonant cluster',
    examples: {
      match: ['example1234bcd@gmail.com', 'examplename1234bcd5@gmail.com'],
      noMatch: ['daniel1985@gmail.com', 'sarah123abc@gmail.com'],
    },
  },
  {
    slug: 'sms-gateways',
    target: 'email',
    purpose: 'spam',
    pattern: '[0-9]+@(tmomail\\.net|vtext\\.com|txt\\.att\\.net|txt\\.bellmobility\\.ca)$',
    score: RULE_SCORES.strong,
    description: 'Carrier SMS / email gateway address',
    examples: {
      match: ['5551234567@vtext.com', '5551234567@txt.att.net'],
      noMatch: ['5551234567@gmail.com'],
    },
  },
  {
    slug: 'very-short-local-part',
    target: 'email',
    purpose: 'spam',
    pattern: '^\\w{1,2}@(icloud|gmail|outlook|hotmail)\\.(com|co\\.uk|com\\.au)$',
    score: RULE_SCORES.moderate,
    description: 'One or two character local part at a big free provider',
    examples: {
      match: ['ab@gmail.com', 'x@icloud.com', 'jo@hotmail.co.uk'],
      noMatch: ['abc@gmail.com', 'ab@gmail.de'],
    },
  },
  {
    slug: 'blogspot-email',
    target: 'email',
    purpose: 'spam',
    pattern: '\\.blogspot\\.',
    score: RULE_SCORES.moderate,
    description: 'Blogspot host in the address',
    examples: { match: ['bot@spam.blogspot.com'], noMatch: ['person@blogspot.com'] },
  },
  {
    slug: 'zzz-login',
    target: 'username',
    purpose: 'spam',
    pattern: '^z{3,}\\.z{3,}',
    score: RULE_SCORES.strong,
    description: 'Login of the form zzz.zzz',
    examples: { match: ['zzz.zzz', 'zzzz.zzzzz1'], noMatch: ['zz.zzz', 'zak.zimmer'] },
  },
  {
    slug: 'known-bad-logins',
    target: 'username',
    purpose: 'spam',
    pattern: '^(topchecker|wpx_admin|porn)$',
    score: RULE_SCORES.strong,
    description: 'Known bad literal login names',
    examples: {
      match: ['topchecker', 'wpx_admin', 'porn'],
      noMatch: ['topcheckers', 'wpx_admin2', 'popcorn'],
    },
  },
  {
    slug: 'generated-login-name',
    target: 'username',
    purpose: 'spam',
    pattern: '^(user|wpuser|wpnew)_?[a-z0-9]{6,}$',
    score: RULE_SCORES.moderate,
    description: 'Signup form generated the login and the bot kept it',
    examples: {
      match: ['user_8f3k2p9q', 'wpnew_a1b2c3d4', 'userab12cd'],
      noMatch: ['user2021', 'jsmith'],
    },
  },
  {
    slug: 'blogspot-login',
    target: 'username',
    purpose: 'spam',
    pattern: '\\.blogspot\\.',
    score: RULE_SCORES.moderate,
    description: 'Blogspot host in the login',
    examples: { match: ['spam.blogspot.com'], noMatch: ['blogspotter'] },
  },
];
