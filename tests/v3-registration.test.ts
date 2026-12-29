/**
 * `POST /v3/classify/registration`: the seeded pattern rules, the `registration@1` scorer (ss2's
 * tests and worked examples, ported) and the route. See `docs/api-v3.md` (`POST
 * /v3/classify/registration`).
 *
 * Runs without a database. IP reputations are synthetic (RFC 5737 addresses, RFC 5398 ASNs).
 */

import type { FastifyInstance } from 'fastify';
import { patternRuleProblems } from '../src/admin/pattern-rules.js';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import {
  REGISTRATION_SEED_RULES,
  RULE_SCORES,
  type SeedPatternRule,
} from '../src/db/seed-data/registration-rules.js';
import type { LicenceRow, LicenceStore } from '../src/http/licence.js';
import { buildPatternRules, type PatternRuleRow } from '../src/lookups/pattern-rules.js';
import type { IpReputation } from '../src/reputation/types.js';
import { registration as settings } from '../src/scoring/config.js';
import type { Lookups, PatternRule } from '../src/scoring/lookups.js';
import { createClassifierRegistry } from '../src/scoring/message-checker.js';
import {
  matchingRules,
  scoreRegistration,
  type RegistrationInput,
  type RegistrationScore,
} from '../src/scoring/registration.js';
import type { KeyRecord, V3KeyStore } from '../src/v3/auth.js';
import type { ClassificationRecord } from '../src/v3/classifications.js';
import { withoutPasswordKeys } from '../src/v3/classify/password-keys.js';
import { createMemorySiteStore } from './fakes/site-store.js';
import { emptyLookups, ruleMap } from './fixtures/empty-lookups.js';

const DOCUMENTATION_IP = '203.0.113.10';
const CLEAN_EMAIL = 'jane.smith@example.com';
const MODERATE_RULE_EMAIL = '0000000ab@gmail.com';
const STRONG_RULE_EMAIL = 'bot@mailinator.com';

/** The seed rules compiled, as the lookup holds them after a reload. */
function seededRules(): ReturnType<typeof buildPatternRules>['store'] {
  const rows: PatternRuleRow[] = REGISTRATION_SEED_RULES.map((rule) => ({
    slug: rule.slug,
    target: rule.target,
    purpose: rule.purpose,
    pattern: rule.pattern,
    score: rule.score.toFixed(3),
  }));
  return buildPatternRules(rows).store;
}

const SEEDED = seededRules();

interface LookupOverrides {
  webHostScores?: Record<string, number>;
  badFieldScores?: Record<string, number>;
}

/** The empty lookups, plus the seeded pattern rules and any web host or bad-field scores. */
function registrationLookups(overrides: LookupOverrides = {}): Lookups {
  const base = emptyLookups();
  const webHostScores = overrides.webHostScores ?? {};
  const badFieldScores = overrides.badFieldScores ?? {};
  return {
    ...base,
    patternRules: { getRules: (target) => SEEDED[target] },
    badWebHosts: {
      ...base.badWebHosts,
      getScore: (fqdn) => (fqdn && Object.hasOwn(webHostScores, fqdn) ? webHostScores[fqdn]! : 0),
    },
    badFields: {
      ...base.badFields,
      getAll: () =>
        ruleMap(
          Object.fromEntries(
            Object.entries(badFieldScores).map(([value, score]) => [value, { score }]),
          ),
        ),
    },
  };
}

/** A synthetic reputation: a clean residential GB address unless overridden. */
function reputationFor(address: string, overrides: Partial<IpReputation> = {}): IpReputation {
  return {
    ipAddress: address,
    country: 'GB',
    country3: 'GBR',
    countryName: 'United Kingdom',
    continent: 'EU',
    continentName: 'Europe',
    city: null,
    geoSource: 'MaxMind',
    asn: 64500,
    asnOrg: 'Example Residential ISP',
    isDataCenter: false,
    isAlwaysAllowed: false,
    isSpammer: false,
    isHeavySpammer: false,
    isLoginBruteForcer: false,
    isNetworkAbuser: false,
    isVulnProber: false,
    isHardBlocked: false,
    isBadNetwork: false,
    score: { value: 0.95, description: 'Neutral', isOk: true },
    isCountryTainted: false,
    latitude: 0,
    longitude: 0,
    trustedSource: null,
    ...overrides,
  };
}

const DATACENTER: Partial<IpReputation> = {
  isDataCenter: true,
  asn: 64501,
  asnOrg: 'Example Hosting',
};

/** A normalised registration: a clean address from a public IP unless overridden. */
function registrationInput(overrides: Partial<RegistrationInput> = {}): RegistrationInput {
  return {
    emailAddress: CLEAN_EMAIL,
    isClientIpPrivate: false,
    username: undefined,
    fields: {},
    forceSpam: false,
    blockDataCenters: false,
    countryRestriction: null,
    emailAllowList: [],
    ...overrides,
  };
}

/** Score a registration against a synthetic reputation. */
function score(
  overrides: Partial<RegistrationInput> = {},
  reputation: Partial<IpReputation> = {},
  lookups: Lookups = registrationLookups(),
): RegistrationScore {
  return scoreRegistration(
    registrationInput(overrides),
    reputationFor(DOCUMENTATION_IP, reputation),
    lookups,
  );
}

type Description = 'Ham' | 'Neutral' | 'Spam';

/** The three-way verdict of a score. */
function describe3(result: RegistrationScore): Description {
  let description: Description = 'Neutral';
  if (result.isSpam) {
    description = 'Spam';
  } else if (result.isHam) {
    description = 'Ham';
  }
  return description;
}

/** The slugs `value` matches among the rules for `rule`'s target. */
function slugsMatching(rule: SeedPatternRule, value: string): string[] {
  return matchingRules(SEEDED[rule.target], value).map((match) => match.slug);
}

describe('seeded pattern rules', () => {
  it('ports all 21 of M7s rules, each well formed', () => {
    const allowedScores: number[] = Object.values(RULE_SCORES);
    const slugs = new Set<string>();

    expect(REGISTRATION_SEED_RULES).toHaveLength(21);
    for (const rule of REGISTRATION_SEED_RULES) {
      expect(rule.slug).toMatch(/^[a-z0-9-]+$/);
      expect(slugs.has(rule.slug)).toBe(false);
      slugs.add(rule.slug);
      expect(allowedScores).toContain(rule.score);
      expect(rule.description).not.toBe('');
      expect(rule.examples.match.length).toBeGreaterThan(0);
      expect(rule.examples.noMatch.length).toBeGreaterThan(0);
    }
    expect(SEEDED.email).toHaveLength(17);
    expect(SEEDED.username).toHaveLength(4);
  });

  it('marks only the undeliverable-address rule as validity', () => {
    const validity = REGISTRATION_SEED_RULES.filter((rule) => rule.purpose === 'validity');
    expect(validity.map((rule) => rule.slug)).toEqual(['dotted-local-part-edge']);
  });

  it.each(REGISTRATION_SEED_RULES.map((rule) => [rule.slug, rule] as const))(
    '%s matches its match examples and misses its noMatch examples',
    (_slug, rule) => {
      for (const example of rule.examples.match) {
        expect(slugsMatching(rule, example)).toContain(rule.slug);
      }
      for (const example of rule.examples.noMatch) {
        expect(slugsMatching(rule, example)).not.toContain(rule.slug);
      }
    },
  );

  it('leaves ordinary addresses clean', () => {
    const cleanAddresses = [
      'john.smith@gmail.com',
      'first.last@outlook.com',
      'j.a.smith@btinternet.com',
      'info@example.rest',
      'hello@example.xyz',
      'someone@telia.com',
      'person+newsletter@gmail.com',
      'accounts@company.co.uk',
      'alice@mail.company.com',
    ];
    for (const address of cleanAddresses) {
      expect(matchingRules(SEEDED.email, address)).toEqual([]);
    }
  });

  it('matches case-insensitively after trimming', () => {
    expect(
      matchingRules(SEEDED.email, '  A.B.D.E.F.G.@GMAIL.COM ').map((rule) => rule.slug),
    ).toEqual(['dotted-local-part-edge']);
  });

  it('reports both rules an address hits', () => {
    expect(
      matchingRules(SEEDED.email, 'bot@c.welcometotijuana.com')
        .map((rule) => rule.slug)
        .sort(),
    ).toEqual(['disposable-mail-providers', 'known-bad-domain-suffixes']);
  });
});

describe('patternRuleProblems', () => {
  const goodRule = {
    slug: 'new-rule',
    target: 'email' as const,
    purpose: 'spam' as const,
    pattern: '@spam\\.example$',
    score: 2,
    description: 'A test domain',
    examples: { match: ['Bot@Spam.Example'], noMatch: ['person@example.com'] },
  };

  it('accepts every seeded rule', () => {
    for (const rule of REGISTRATION_SEED_RULES) {
      expect(patternRuleProblems(rule)).toEqual([]);
    }
  });

  it('accepts a good rule, testing examples as the scorer does', () => {
    expect(patternRuleProblems(goodRule)).toEqual([]);
  });

  it('lists every problem at once', () => {
    expect(
      patternRuleProblems({
        ...goodRule,
        slug: 'Bad Slug',
        description: '',
        examples: { match: ['person@example.com'], noMatch: ['bot@spam.example'] },
      }),
    ).toEqual([
      'slug must be 1-64 lower-case letters, digits and hyphens',
      'description must be 1-255 characters',
      'does not match its example "person@example.com"',
      'matches its noMatch example "bot@spam.example"',
    ]);
  });

  it('refuses a pattern that does not compile, and a rule with no examples', () => {
    const problems = patternRuleProblems({
      ...goodRule,
      pattern: '(',
      examples: { match: [], noMatch: [] },
    });
    expect(problems[0]).toBe('needs at least one match example and one noMatch example');
    expect(problems[1]).toMatch(/^pattern does not compile/);
  });
});

describe('buildPatternRules', () => {
  const errors: string[] = [];
  const logger = {
    info: () => undefined,
    warn: () => undefined,
    error: (message: string) => errors.push(message),
  };
  const built = buildPatternRules(
    [
      { slug: 'good', target: 'email', purpose: 'spam', pattern: '^x', score: '2.000' },
      { slug: 'broken', target: 'email', purpose: 'spam', pattern: '(', score: 3 },
      { slug: 'stray', target: 'phone', purpose: 'spam', pattern: 'x', score: 3 },
      { slug: 'odd', target: 'email', purpose: 'maybe', pattern: 'x', score: 3 },
    ],
    logger,
  );

  it('keeps the good rule with a numeric score and no flags', () => {
    expect(built.count).toBe(1);
    const rule = built.store.email[0] as PatternRule;
    expect(rule.score).toBe(2);
    expect(rule.regex.flags).toBe('');
  });

  it('drops and logs a bad pattern, an unknown target and an unknown purpose', () => {
    expect(errors).toHaveLength(3);
    expect(errors[0]).toMatch(/broken/);
  });
});

describe('registration@1 scoring: worked examples', () => {
  const scenarios: Array<
    [string, Partial<RegistrationInput>, Partial<IpReputation>, number, Description]
  > = [
    ['clean, residential', {}, {}, 0, 'Ham'],
    ['clean, datacenter', {}, DATACENTER, 1, 'Neutral'],
    ['clean, datacenter, blockDataCenters', { blockDataCenters: true }, DATACENTER, 11, 'Spam'],
    ['moderate rule, residential', { emailAddress: MODERATE_RULE_EMAIL }, {}, 2, 'Neutral'],
    ['moderate rule, datacenter', { emailAddress: MODERATE_RULE_EMAIL }, DATACENTER, 3, 'Spam'],
    ['strong rule, residential', { emailAddress: STRONG_RULE_EMAIL }, {}, 3, 'Spam'],
    ['clean, heavy spammer', {}, { isSpammer: true, isHeavySpammer: true }, 100, 'Spam'],
    ['clean, hard-blocked', {}, { isHardBlocked: true }, 100, 'Spam'],
  ];

  it.each(scenarios)('%s', (_label, input, reputation, expectedScore, expectedDescription) => {
    const result = score(input, reputation);
    expect(result.score).toBe(expectedScore);
    expect(describe3(result)).toBe(expectedDescription);
  });
});

describe('registration@1 scoring: the email allow-list', () => {
  const allowList: Partial<RegistrationInput> = {
    emailAllowList: ['.ac.uk'],
    countryRestriction: { mode: 'allow-list', countryCodes: ['GB', 'IE'] },
  };
  const china: Partial<IpReputation> = {
    country: 'CN',
    countryName: 'China',
    continentName: 'Asia',
  };

  const scenarios: Array<
    [string, Partial<RegistrationInput>, Partial<IpReputation>, number, Description]
  > = [
    ['allow-listed, China', { emailAddress: 'foobar@example.ac.uk' }, china, 100, 'Spam'],
    [
      'allow-listed, many dots, UK',
      { emailAddress: 'a.b.d.e.f.g.h.i@example.ac.uk' },
      {},
      0,
      'Ham',
    ],
    [
      'allow-listed, UK datacenter, blockDataCenters',
      { emailAddress: 'someone@example.ac.uk', blockDataCenters: true },
      DATACENTER,
      11,
      'Spam',
    ],
  ];

  it.each(scenarios)('%s', (_label, input, reputation, expectedScore, expectedDescription) => {
    const result = score({ ...allowList, ...input }, reputation);
    expect(result.score).toBe(expectedScore);
    expect(describe3(result)).toBe(expectedDescription);
    expect(result.isEmailAllowListed).toBe(true);
  });

  it('no longer suppresses a validity rule: an undeliverable allow-listed address is spam', () => {
    const result = score({ ...allowList, emailAddress: 'a.b.d.e.f.g.h.i.@example.ac.uk' });
    expect(result.score).toBe(RULE_SCORES.strong);
    expect(describe3(result)).toBe('Spam');
    expect(result.checks['email-rules'].scoredPurpose).toBe('validity');
    expect(result.checks['email-rules'].isSuppressed).toBe(false);
  });

  it('still suppresses a spam rule for an allow-listed address', () => {
    const result = score({ emailAllowList: ['mailinator.com'], emailAddress: STRONG_RULE_EMAIL });
    expect(result.score).toBe(0);
    expect(result.checks['email-rules'].isSuppressed).toBe(true);
    expect(result.checks['email-rules'].matchedSlugs).toContain('disposable-mail-providers');
  });

  it('scores the same undeliverable address with no allow-list', () => {
    expect(score({ emailAddress: 'a.b.d.e.f.g.h.i.@example.ac.uk' }).score).toBe(3);
  });

  it('switches off the email checks only: a heavy spammer is still blocked', () => {
    const result = score(
      { emailAddress: 'someone@example.ac.uk', emailAllowList: ['.ac.uk'] },
      { isSpammer: true, isHeavySpammer: true },
    );
    expect(result.score).toBe(100);
    expect(result.isEmailAllowListed).toBe(true);
  });

  it('is a literal suffix match (E22)', () => {
    expect(
      score({ emailAddress: 'badguy@exampleac.uk', emailAllowList: ['ac.uk'] }).isEmailAllowListed,
    ).toBe(true);
    expect(
      score({ emailAddress: 'badguy@exampleac.uk', emailAllowList: ['.ac.uk'] }).isEmailAllowListed,
    ).toBe(false);
  });

  it('suppresses the email heuristics but not the field checks', () => {
    const lookups = registrationLookups({
      webHostScores: { 'spam.ac.uk': 4 },
      badFieldScores: { 'I am a hacker': 2 },
    });
    const input: Partial<RegistrationInput> = {
      emailAddress: 'a%b&c%d@spam.ac.uk',
      fields: { billing_name: 'I am a hacker' },
    };

    const suppressed = score({ ...input, emailAllowList: ['.ac.uk'] }, {}, lookups);
    expect(suppressed.checks['email-heuristics']).toEqual({ score: 0, isSuppressed: true });
    expect(suppressed.checks.fields.score).toBe(2);
    expect(suppressed.score).toBe(2);

    const unsuppressed = score(input, {}, lookups);
    expect(unsuppressed.checks['email-heuristics'].score).toBe(
      settings.unusualCharactersInLocalPart.score2 + 4,
    );
  });
});

describe('registration@1 scoring: heuristics, IP, fields, username and signals', () => {
  it('scores a blocked country domain in block-list mode', () => {
    const result = score({
      emailAddress: 'someone@example.ru',
      countryRestriction: { mode: 'block-list', countryCodes: ['RU'] },
    });
    expect(result.checks['email-heuristics'].score).toBe(settings.blockedEmailCountryDomainScore);
    expect(result.checks['ip-reputation'].score).toBe(0);
  });

  it('scores a known spammer and a low reputation', () => {
    const spammer = score({}, { isSpammer: true });
    expect(spammer.score).toBe(settings.knownSpammerScore);
    expect(describe3(spammer)).toBe('Spam');

    const lowReputation = score({}, { score: { value: 0.4, description: 'Poor', isOk: false } });
    expect(lowReputation.score).toBe(settings.lowReputationCutoff.score);
  });

  it('never lowers the score for a trusted address (E13)', () => {
    const trusted = {
      isAlwaysAllowed: true,
      trustedSource: 'Googlebot',
      score: { value: 1, description: 'Trusted', isOk: true },
    };
    expect(score({ emailAddress: STRONG_RULE_EMAIL }, trusted).score).toBe(3);
  });

  it('scores nothing for a private address and notes it (E12)', () => {
    const result = score(
      { isClientIpPrivate: true },
      {
        country: null,
        isAlwaysAllowed: true,
        trustedSource: 'Private',
        score: { value: 1, description: 'Trusted', isOk: true },
      },
    );
    expect(result.score).toBe(0);
    expect(result.notes.some((note) => note.includes('private or loopback'))).toBe(true);
  });

  it('applies a country restriction to public addresses only (E12, E15)', () => {
    const blockGb = { countryRestriction: { mode: 'block-list' as const, countryCodes: ['GB'] } };
    const allowIe = { countryRestriction: { mode: 'allow-list' as const, countryCodes: ['IE'] } };
    const allowGb = { countryRestriction: { mode: 'allow-list' as const, countryCodes: ['GB'] } };

    expect(score(blockGb).score).toBe(100);
    expect(score(allowIe).score).toBe(100);
    expect(score(allowGb).score).toBe(0);

    // An unlocatable public address fails an allow-list but never matches a block-list.
    expect(score(allowGb, { country: null }).score).toBe(settings.ipCountryRestrictionScore);
    expect(score(blockGb, { country: null }).score).toBe(0);

    const privateResult = score({ ...allowGb, isClientIpPrivate: true }, { country: null });
    expect(privateResult.score).toBe(0);
    expect(privateResult.notes.some((note) => note.includes('not public'))).toBe(true);
  });

  it('forces spam on signals.forceSpam', () => {
    expect(score({ forceSpam: true }).checks.hints.score).toBe(settings.forceSpamScore);
  });

  it('adds up bad field values, and takes the highest username rule', () => {
    const lookups = registrationLookups({ badFieldScores: { 'Spam Corp': 1.5 } });
    const result = score(
      {
        fields: {
          billing_company: 'Spam Corp',
          user_login: 'topchecker',
          account_username: 'user_8f3k2p9q',
        },
      },
      {},
      lookups,
    );
    expect(result.checks.fields.score).toBe(1.5);
    expect(result.checks.username.score).toBe(RULE_SCORES.strong);
    expect(result.checks.username.matchedSlugs!.sort()).toEqual([
      'generated-login-name',
      'known-bad-logins',
    ]);
    expect(result.score).toBe(1.5 + RULE_SCORES.strong);
  });

  it('tests author.username against the username rules and bad_fields', () => {
    const lookups = registrationLookups({ badFieldScores: { TopChecker: 0.5 } });
    const result = score({ username: 'TopChecker' }, {}, lookups);
    expect(result.checks.username.score).toBe(RULE_SCORES.strong);
    expect(result.checks.fields.score).toBe(0.5);
  });

  it('ignores the username rules on fields that are not login names', () => {
    expect(
      score({ fields: { billing_company: 'topchecker', billing_city: 'zzz.zzz' } }).score,
    ).toBe(0);
  });

  it('names no rule and echoes no address in its notes', () => {
    const result = score({
      emailAddress: 'a.b.d.e.f.g.h.i.@example.ac.uk',
      username: 'topchecker',
    });
    const text = JSON.stringify(result.notes);
    for (const rule of REGISTRATION_SEED_RULES) {
      expect(text).not.toContain(rule.slug);
    }
    expect(text).not.toContain('example.ac');
    expect(text).not.toContain('topchecker');
  });
});

describe('withoutPasswordKeys', () => {
  it('drops every key containing "pass", at any depth', () => {
    const { value, droppedPaths } = withoutPasswordKeys({
      author: { email: 'a@b.example', password: 'x' },
      fields: { user_pass: 'x', PASS1: 'x', city: 'Leeds', nested: { passphrase: 'x', kept: 1 } },
    });
    expect(value).toEqual({
      author: { email: 'a@b.example' },
      fields: { city: 'Leeds', nested: { kept: 1 } },
    });
    expect(droppedPaths).toEqual([
      'author.password',
      'fields.user_pass',
      'fields.PASS1',
      'fields.nested.passphrase',
    ]);
  });
});

// ── The route ─────────────────────────────────────────────────────────────

const CLASSIFY_KEY = `ss_${'R'.repeat(40)}`;

function licenceRow(overrides: Partial<LicenceRow> = {}): LicenceRow {
  return {
    licence_id: 42,
    api_key_id: 7,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 3,
    daily_call_quota: 100,
    ...overrides,
  };
}

interface Harness {
  app: FastifyInstance;
  metered: string[];
  saved: ClassificationRecord[];
  events: Array<{ ip: string; event: string }>;
  lookedUp: string[];
}

function buildHarness(
  reputations: Record<string, Partial<IpReputation>> = {},
  lookups: Lookups = registrationLookups(),
): Harness {
  const metered: string[] = [];
  const saved: ClassificationRecord[] = [];
  const events: Array<{ ip: string; event: string }> = [];
  const lookedUp: string[] = [];
  const record: KeyRecord = {
    row: licenceRow(),
    scopes: ['classify'],
    hint: 'ss_RRRR…RRRR',
    licenceTitle: 'Example',
  };
  const v3KeyStore: V3KeyStore = {
    findByKeyHash: (keyHash) =>
      Promise.resolve(keyHash.equals(hashApiKey(CLASSIFY_KEY)) ? record : undefined),
  };
  const licenceStore: LicenceStore = { findByApiKey: () => Promise.resolve(licenceRow()) };
  const meter = {
    record: (_licence: unknown, callTypeName: string) => {
      metered.push(callTypeName);
      return Promise.resolve();
    },
  };
  const eventLogger = {
    logIpEvent: (ip: string, event: string) => {
      events.push({ ip, event });
      return Promise.resolve();
    },
  };

  const app = buildApp({
    ...testAppOptions(),
    v3KeyStore,
    licenceStore,
    siteStore: createMemorySiteStore(),
    classificationStore: {
      save: (classification) => {
        saved.push(classification);
        return Promise.resolve();
      },
    },
    scoring: {
      classifiers: createClassifierRegistry(lookups, {
        senderIpReputation: { slug: 'sender-ip-reputation', scan: () => undefined },
      }),
      lookups,
      meter,
      eventLogger,
      reputation: {
        getIpAddressReputation: (address) => {
          lookedUp.push(address);
          return Promise.resolve(reputationFor(address, reputations[address]));
        },
      },
    },
  });

  return { app, metered, saved, events, lookedUp };
}

async function post(app: FastifyInstance, body: unknown) {
  return app.inject({
    method: 'POST',
    url: '/v3/classify/registration',
    headers: { authorization: `Bearer ${CLASSIFY_KEY}`, 'x-caller': 'example.com' },
    payload: body as Record<string, unknown>,
  });
}

/** Wait for the fire-and-forget save and metering to land. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

const MINIMAL = { client: { ip: DOCUMENTATION_IP }, author: { email: CLEAN_EMAIL } };

describe('POST /v3/classify/registration', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = buildHarness({
      '198.51.100.20': DATACENTER,
      '8.8.4.66': { isHeavySpammer: true, isSpammer: true },
    });
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('classifies a clean registration as ham, with the registration envelope', async () => {
    const response = await post(harness.app, { reference: 'user-9', ...MINIMAL });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.classification).toMatchObject({
      kind: 'registration',
      reference: 'user-9',
      verdict: 'ham',
      score: 0,
      thresholds: { ham: 0, spam: 2.9 },
      reasons: [],
      engine: { profile: 'registration@1' },
    });
    expect(body.emailAddress).toEqual({ isAllowListed: false });
    expect(body.client).toMatchObject({ ip: DOCUMENTATION_IP, country: 'GB', isDataCenter: false });
    expect(Object.keys(body)).toEqual([
      'timing',
      'classification',
      'client',
      'emailAddress',
      'notes',
    ]);

    await settle();
    expect(harness.metered).toEqual(['classify-registration']);
    expect(harness.saved).toHaveLength(1);
    expect(harness.saved[0]).toMatchObject({
      kind: 'registration',
      profile: 'registration@1',
      verdict: 'ham',
    });
    expect(harness.events).toEqual([]);
  });

  it('reports each check that moved the score as a reason', async () => {
    const response = await post(harness.app, {
      client: { ip: '198.51.100.20' },
      author: { email: MODERATE_RULE_EMAIL },
    });
    const body = response.json();
    expect(body.classification.verdict).toBe('spam');
    expect(body.classification.score).toBe(3);
    expect(body.classification.reasons).toEqual([
      {
        code: 'author.email',
        score: 2,
        message: 'The email address matches a pattern common in spam',
      },
      {
        code: 'client.reputation',
        score: 1,
        message:
          "The client's IP address has a poor reputation, is in a data centre or is from a restricted country",
      },
    ]);
  });

  it('words an undeliverable address as such', async () => {
    const response = await post(harness.app, {
      ...MINIMAL,
      author: { email: 'a.b.c.@gmail.com' },
    });
    expect(response.json().classification.reasons).toEqual([
      { code: 'author.email', score: 3, message: 'The email address cannot receive mail' },
    ]);
  });

  it('writes a spam event for a spam verdict from a public address', async () => {
    await post(harness.app, { client: { ip: '8.8.4.66' }, author: { email: CLEAN_EMAIL } });
    expect(harness.events).toEqual([{ ip: '8.8.4.66', event: 'spam' }]);
  });

  it('writes no spam event for a private or trusted address', async () => {
    const trusted = buildHarness({ '8.8.4.30': { trustedSource: 'Googlebot' } });
    await post(trusted.app, { client: { ip: '8.8.4.30' }, author: { email: STRONG_RULE_EMAIL } });
    await post(trusted.app, { client: { ip: '10.1.2.3' }, author: { email: STRONG_RULE_EMAIL } });
    expect(trusted.events).toEqual([]);
    await trusted.app.close();
  });

  it('notes a private client address', async () => {
    const response = await post(harness.app, {
      client: { ip: '192.168.1.5' },
      author: { email: CLEAN_EMAIL },
    });
    expect(response.json().notes).toContain(
      'client.ip is a private or loopback address, so it has no reputation or country',
    );
  });

  it('unwraps an IPv4-mapped address before looking it up', async () => {
    const response = await post(harness.app, {
      client: { ip: `::ffff:${DOCUMENTATION_IP}` },
      author: { email: CLEAN_EMAIL },
    });
    expect(response.json().client.ip).toBe(DOCUMENTATION_IP);
    expect(harness.lookedUp).toEqual([DOCUMENTATION_IP]);
  });

  it('maps policy and signals onto the scorer', async () => {
    const datacenter = { client: { ip: '198.51.100.20' }, author: { email: CLEAN_EMAIL } };
    expect((await post(harness.app, datacenter)).json().classification.score).toBe(1);
    expect(
      (await post(harness.app, { ...datacenter, policy: { blockDataCenters: true } })).json()
        .classification.score,
    ).toBe(11);
    expect(
      (await post(harness.app, { ...MINIMAL, signals: { forceSpam: true } })).json().classification
        .score,
    ).toBe(100);
    expect(
      (
        await post(harness.app, {
          ...MINIMAL,
          policy: { countryRestriction: { mode: 'allow-list', countryCodes: ['IE'] } },
        })
      ).json().classification.score,
    ).toBe(100);
  });

  it('reports the allow-list in the emailAddress block and notes unusable entries', async () => {
    const response = await post(harness.app, {
      client: { ip: DOCUMENTATION_IP },
      author: { email: 'someone@example.ac.uk' },
      policy: { emailAllowList: ['.ac.uk', '', '@nhs.uk'] },
    });
    const body = response.json();
    expect(body.emailAddress).toEqual({ isAllowListed: true });
    expect(body.notes).toContain('Ignored 2 policy.emailAllowList entries: empty or containing @');
  });

  it('scores the username', async () => {
    const response = await post(harness.app, {
      ...MINIMAL,
      author: { email: CLEAN_EMAIL, username: 'wpx_admin' },
    });
    expect(response.json().classification.reasons).toEqual([
      {
        code: 'author.username',
        score: 3,
        message: 'The username matches a pattern common in spam',
      },
    ]);
  });

  it('ignores a legacy hints field with a note', async () => {
    const response = await post(harness.app, {
      ...MINIMAL,
      fields: { 'spam-shield-hints': 'force-to-spam' },
    });
    const body = response.json();
    expect(body.classification.score).toBe(0);
    expect(body.notes).toContain(
      'Ignored fields.spam-shield-hints: send signals.forceSpam or policy.blockDataCenters instead',
    );
  });

  it('never stores or scores a password', async () => {
    const lookups = registrationLookups({ badFieldScores: { 'hunter2-secret': 50 } });
    const withBadField = buildHarness({}, lookups);
    const response = await post(withBadField.app, {
      client: { ip: DOCUMENTATION_IP },
      author: { email: CLEAN_EMAIL, password: 'hunter2-secret' },
      fields: { user_pass: 'hunter2-secret', city: 'Leeds' },
    });
    const body = response.json();
    expect(body.classification.score).toBe(0);
    expect(body.notes).toEqual(
      expect.arrayContaining([
        'Not stored: author.password, a key containing "pass"',
        'Not stored: fields.user_pass, a key containing "pass"',
      ]),
    );
    await settle();
    expect(JSON.stringify(withBadField.saved[0]!.input)).not.toContain('hunter2');
    expect(withBadField.saved[0]!.input).toEqual({
      client: { ip: DOCUMENTATION_IP },
      author: { email: CLEAN_EMAIL },
      fields: { city: 'Leeds' },
    });
    await withBadField.app.close();
  });

  it('reveals no rule slug and echoes no request value', async () => {
    const response = await post(harness.app, {
      client: { ip: '198.51.100.20' },
      author: { email: 'a.b.d.e.f.g.h.i.@example.ac.uk', username: 'topchecker' },
      fields: { billing_city: 'Secret City Value' },
      policy: {
        emailAllowList: ['.ac.uk'],
        blockDataCenters: true,
        countryRestriction: { mode: 'allow-list', countryCodes: ['GB', 'IE'] },
      },
    });
    const text = response.body;
    for (const rule of REGISTRATION_SEED_RULES) {
      expect(text).not.toContain(rule.slug);
    }
    for (const value of ['Secret City Value', 'topchecker', '.ac.uk', 'example.ac', '"IE"']) {
      expect(text).not.toContain(value);
    }
  });

  it.each([
    ['no client.ip', { author: { email: CLEAN_EMAIL } }],
    ['no author.email', { client: { ip: DOCUMENTATION_IP }, author: {} }],
    ['no @', { client: { ip: DOCUMENTATION_IP }, author: { email: 'no-at-sign.example.com' } }],
    ['two @', { client: { ip: DOCUMENTATION_IP }, author: { email: 'a@b@example.com' } }],
    [
      'inner space',
      { client: { ip: DOCUMENTATION_IP }, author: { email: 'jane smith@example.com' } },
    ],
    ['empty local part', { client: { ip: DOCUMENTATION_IP }, author: { email: '@example.com' } }],
    [
      'too long',
      { client: { ip: DOCUMENTATION_IP }, author: { email: `${'x'.repeat(250)}@example.com` } },
    ],
    ['not an IP', { client: { ip: 'not-an-ip' }, author: { email: CLEAN_EMAIL } }],
    [
      'too many allow-list entries',
      {
        ...MINIMAL,
        policy: {
          emailAllowList: Array.from({ length: 101 }, (_unused, index) => `.e${index}.com`),
        },
      },
    ],
  ])('refuses a request with %s', async (_label, body) => {
    const response = await post(harness.app, body);
    expect(response.statusCode).toBe(400);
    expect(harness.lookedUp).toEqual([]);
  });

  it('accepts an RFC-invalid but parseable address, trimmed and lower-cased (E2, E3)', async () => {
    const response = await post(harness.app, {
      client: { ip: DOCUMENTATION_IP },
      author: { email: '  A.B.D.E.F.G.@Gmail.COM ' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().classification.score).toBe(3);
  });

  it('publishes its spec', async () => {
    const spec = (await harness.app.inject({ url: '/v3/kinds/registration' })).json();
    expect(spec).toMatchObject({
      kind: 'registration',
      thresholds: { ham: 0, spam: 2.9 },
      policy: ['countryRestriction', 'blockDataCenters', 'emailAllowList'],
      spamEvent: 'spam',
    });
    expect(spec.requestSchema.required).toEqual(['client', 'author']);
    expect(JSON.stringify(spec.requestSchema)).not.toMatch(/password/i);
  });
});
