/**
 * Blocked email addresses: the normaliser, the extractor, the `blocked-emails` lookup, the scan,
 * and its effect on every v3 kind that carries text. Legacy `POST /message` never sees it. See
 * `docs/rules.md` (*Blocked email addresses*).
 *
 * Runs without a database. IP reputations are synthetic.
 */

import type { FastifyInstance } from 'fastify';
import type { Knex } from 'knex';
import { DEFAULT_BLOCKED_EMAIL_SCORE, requireEmailAddress } from '../src/admin/blocked-emails.js';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import { extractEmailAddresses, normaliseEmailAddress } from '../src/email/addresses.js';
import type { LicenceRow, LicenceStore } from '../src/http/licence.js';
import { buildBlockedEmails, createBlockedEmailsLookup } from '../src/lookups/blocked-emails.js';
import type { IpReputation } from '../src/reputation/types.js';
import { scanBlockedEmails } from '../src/scoring/blocked-emails.js';
import type { BlockedEmailsLookup, Lookups } from '../src/scoring/lookups.js';
import { createClassifierRegistry } from '../src/scoring/message-checker.js';
import { scoreRegistration, type RegistrationInput } from '../src/scoring/registration.js';
import type { KeyRecord, V3KeyStore } from '../src/v3/auth.js';
import type { ClassificationRecord } from '../src/v3/classifications.js';
import { registrationReasons } from '../src/v3/classify/registration.js';
import { scrubDetail } from '../src/v3/retention.js';
import { createMemorySiteStore } from './fakes/site-store.js';
import { emptyLookups } from './fixtures/empty-lookups.js';

const BLOCKED = 'spambot@gmail.com';
const BLOCKED_AS_SENT = 'spam.bot@gmail.com';
const CLASSIFY_KEY = `ss_${'B'.repeat(40)}`;
// A public unicast address: the route writes no spam event against a documentation range.
const CLIENT_IP = '8.8.4.77';
const ORDINARY_BODY = 'Thanks for writing this up, it helped me fix my own installation today.';

/** A lookup holding `scores`, keyed by normalised address. */
function blockedLookup(scores: Record<string, number>): BlockedEmailsLookup {
  const store = buildBlockedEmails(
    Object.entries(scores).map(([address, score]) => ({ address, score })),
  ).store;
  return { getScore: (address) => store[address] };
}

/** The empty lookups with `blocked` as the blocked-email list. */
function lookupsBlocking(scores: Record<string, number>): Lookups {
  return { ...emptyLookups(), blockedEmails: blockedLookup(scores) };
}

describe('normaliseEmailAddress', () => {
  it.each([
    ['spam.bot@gmail.com', 'spambot@gmail.com'],
    ['  Spam.Bot@GMAIL.com ', 'spambot@gmail.com'],
    ['s.p.a.m.b.o.t@gmail.com', 'spambot@gmail.com'],
    ['spam.bot+offers@gmail.com', 'spambot@gmail.com'],
    ['spam.bot@googlemail.com', 'spambot@gmail.com'],
    ['mailto:Spam.Bot@gmail.com', 'spambot@gmail.com'],
    ['<spam.bot@gmail.com>', 'spambot@gmail.com'],
    ['first.last+tag@outlook.com', 'first.last@outlook.com'],
    ['First.Last+tag@Example.co.uk', 'first.last+tag@example.co.uk'],
  ])('%s → %s', (raw, expected) => {
    expect(normaliseEmailAddress(raw)).toBe(expected);
  });

  it.each([
    [''],
    ['not an address'],
    ['@gmail.com'],
    ['+tag@gmail.com'],
    ['someone@localhost'],
    ['someone@-bad-.com'],
    ['some one@example.com'],
    [`${'a'.repeat(65)}@example.com`],
  ])('rejects %j', (raw) => {
    expect(normaliseEmailAddress(raw)).toBeNull();
  });
});

describe('extractEmailAddresses', () => {
  it('finds each distinct address once, normalised, in the order first seen', () => {
    const text = 'Write to Spam.Bot@gmail.com. Or spambot+x@googlemail.com, or sales@example.org!';
    expect(extractEmailAddresses(text)).toEqual(['spambot@gmail.com', 'sales@example.org']);
  });

  it('finds an address inside a mailto link and angle brackets', () => {
    expect(extractEmailAddresses('mailto:spam.bot@gmail.com <other@example.net>')).toEqual([
      'spambot@gmail.com',
      'other@example.net',
    ]);
  });

  it('finds nothing in text without an address', () => {
    expect(extractEmailAddresses('No address here, just an @ sign and a dot.')).toEqual([]);
  });

  it('stays fast on a hostile 100 KB body', () => {
    const hostile = `${'a'.repeat(100 * 1024)}@`;
    const startedAt = performance.now();
    expect(extractEmailAddresses(hostile)).toEqual([]);
    expect(performance.now() - startedAt).toBeLessThan(500);
  });
});

describe('the blocked-emails lookup', () => {
  /** A knex stand-in whose select resolves to `rows`. */
  function fakeDb(rows: unknown[]): Knex {
    const chain = {
      select: () => chain,
      then: (onFulfilled: (value: unknown[]) => unknown) => Promise.resolve(rows).then(onFulfilled),
    };
    return (() => chain) as unknown as Knex;
  }

  it('indexes rows by their normalised form, skipping rows that are not addresses', async () => {
    const lookup = createBlockedEmailsLookup(
      fakeDb([
        { address: 'Spam.Bot@gmail.com', score: '10.000' },
        { address: 'not an address', score: 5 },
      ]),
    );
    await expect(lookup.reload()).resolves.toBe(1);
    expect(lookup.getScore(BLOCKED)).toBe(10);
    expect(lookup.getScore('someone@example.com')).toBeUndefined();
  });

  it('never reads a prototype key as a block', () => {
    const lookup = blockedLookup({ [BLOCKED]: 10 });
    for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(lookup.getScore(key)).toBeUndefined();
    }
  });
});

describe('scanBlockedEmails', () => {
  it('adds each distinct blocked address once, across every text', () => {
    const lookup = blockedLookup({ [BLOCKED]: 10, 'other@example.com': 4 });
    const result = scanBlockedEmails(
      [BLOCKED_AS_SENT, `Contact ${BLOCKED_AS_SENT} or other@example.com`, 'clean@example.org'],
      lookup,
    );
    expect(result).toEqual({
      score: 14,
      addresses: [
        { address: BLOCKED, score: 10 },
        { address: 'other@example.com', score: 4 },
      ],
    });
  });

  it('scores nothing when nothing is blocked', () => {
    expect(scanBlockedEmails([BLOCKED_AS_SENT], blockedLookup({}))).toEqual({
      score: 0,
      addresses: [],
    });
  });
});

describe('the admin helpers', () => {
  it('stores the normalised form and refuses a non-address', () => {
    expect(requireEmailAddress('Spam.Bot+x@GoogleMail.com')).toBe(BLOCKED);
    expect(() => requireEmailAddress('spam.bot')).toThrow('"spam.bot" is not an email address');
  });

  it('blocks with a score of 10 by default', () => {
    expect(DEFAULT_BLOCKED_EMAIL_SCORE).toBe(10);
  });
});

/** A synthetic clean residential reputation. */
function reputationFor(address: string): IpReputation {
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
  };
}

describe('registration@1: the blocked-email check', () => {
  const registration: RegistrationInput = {
    emailAddress: 'jane.smith@example.com',
    isClientIpPrivate: false,
    username: undefined,
    fields: {},
    forceSpam: false,
    blockDataCenters: false,
    countryRestriction: null,
    emailAllowList: [],
  };

  it('scores a blocked author email, and says why', () => {
    const result = scoreRegistration(
      { ...registration, emailAddress: BLOCKED_AS_SENT },
      reputationFor(CLIENT_IP),
      lookupsBlocking({ [BLOCKED]: 10 }),
    );
    expect(result.checks['blocked-email']).toEqual({ score: 10, blockedAddresses: [BLOCKED] });
    expect(result.isSpam).toBe(true);
    expect(registrationReasons(result.checks)).toContainEqual({
      code: 'email.blocked',
      score: 10,
      message: 'Contains an email address blocked for spam',
    });
  });

  it('finds a blocked address in the username and the form fields', () => {
    const result = scoreRegistration(
      { ...registration, username: BLOCKED_AS_SENT, fields: { phone: 'or other@example.com' } },
      reputationFor(CLIENT_IP),
      lookupsBlocking({ [BLOCKED]: 10, 'other@example.com': 2 }),
    );
    expect(result.checks['blocked-email'].score).toBe(12);
  });

  it('is not switched off by the email allow-list', () => {
    const result = scoreRegistration(
      { ...registration, emailAddress: BLOCKED_AS_SENT, emailAllowList: ['gmail.com'] },
      reputationFor(CLIENT_IP),
      lookupsBlocking({ [BLOCKED]: 10 }),
    );
    expect(result.isEmailAllowListed).toBe(true);
    expect(result.checks['blocked-email'].score).toBe(10);
    expect(result.isSpam).toBe(true);
  });

  it('scores nothing for an address that is not blocked', () => {
    const result = scoreRegistration(
      registration,
      reputationFor(CLIENT_IP),
      lookupsBlocking({ [BLOCKED]: 10 }),
    );
    expect(result.checks['blocked-email']).toEqual({ score: 0, blockedAddresses: [] });
  });
});

function licenceRow(): LicenceRow {
  return {
    licence_id: 42,
    api_key_id: 7,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 3,
    daily_call_quota: 100,
  };
}

interface Harness {
  app: FastifyInstance;
  saved: ClassificationRecord[];
  events: string[];
}

/** The app with `lookups`, synthetic reputations and fake writers. */
function buildHarness(lookups: Lookups): Harness {
  const saved: ClassificationRecord[] = [];
  const events: string[] = [];
  const record: KeyRecord = {
    row: licenceRow(),
    scopes: ['classify'],
    hint: 'ss_BBBB…BBBB',
    licenceTitle: 'Example',
  };
  const v3KeyStore: V3KeyStore = {
    findByKeyHash: (keyHash) =>
      Promise.resolve(keyHash.equals(hashApiKey(CLASSIFY_KEY)) ? record : undefined),
  };
  const licenceStore: LicenceStore = { findByApiKey: () => Promise.resolve(licenceRow()) };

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
      meter: { record: () => Promise.resolve() },
      eventLogger: {
        logIpEvent: (ip: string, event: string) => {
          events.push(`${ip} ${event}`);
          return Promise.resolve();
        },
      },
      reputation: { getIpAddressReputation: (address) => Promise.resolve(reputationFor(address)) },
    },
  });
  return { app, saved, events };
}

async function post(app: FastifyInstance, path: string, body: unknown) {
  return app.inject({
    method: 'POST',
    url: path,
    headers: { authorization: `Bearer ${CLASSIFY_KEY}`, 'x-caller': 'example.com' },
    payload: body as Record<string, unknown>,
  });
}

/** Wait for the fire-and-forget save and event writes to land. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe('v3 routes with a blocked address', () => {
  let blocking: Harness;
  let clean: Harness;

  beforeEach(async () => {
    blocking = buildHarness(lookupsBlocking({ [BLOCKED]: 10 }));
    clean = buildHarness(lookupsBlocking({}));
    await blocking.app.ready();
    await clean.app.ready();
  });

  afterEach(async () => {
    await blocking.app.close();
    await clean.app.close();
  });

  it.each([
    ['contact-message', { author: { email: BLOCKED_AS_SENT }, content: { body: ORDINARY_BODY } }],
    ['contact-message', { content: { body: `${ORDINARY_BODY} Mail ${BLOCKED_AS_SENT}.` } }],
    ['comment', { author: { email: 'Spam.Bot+1@gmail.com' }, content: { body: ORDINARY_BODY } }],
    [
      'comment',
      {
        content: {
          body: `<p>${ORDINARY_BODY} <a href="mailto:${BLOCKED_AS_SENT}">me</a></p>`,
          format: 'html',
        },
      },
    ],
    ['forum-post', { content: { body: ORDINARY_BODY }, fields: { contact: BLOCKED_AS_SENT } }],
    ['registration', { author: { email: BLOCKED_AS_SENT } }],
  ])('%s: adds the block score and turns the verdict to spam', async (kind, request) => {
    const body = { client: { ip: CLIENT_IP }, ...request };
    const blocked = (await post(blocking.app, `/v3/classify/${kind}`, body)).json();
    const unblocked = (await post(clean.app, `/v3/classify/${kind}`, body)).json();

    expect(blocked.classification.score).toBeCloseTo(unblocked.classification.score + 10, 3);
    expect(blocked.classification.verdict).toBe('spam');
    expect(unblocked.classification.verdict).not.toBe('spam');
    expect(blocked.classification.reasons).toContainEqual({
      code: 'email.blocked',
      score: 10,
      message: 'Contains an email address blocked for spam',
    });
    expect(
      unblocked.classification.reasons.map((reason: { code: string }) => reason.code),
    ).not.toContain('email.blocked');

    await settle();
    expect(blocking.events).toEqual([`${CLIENT_IP} spam`]);
  });

  it('stores the matched addresses in the detail', async () => {
    await post(blocking.app, '/v3/classify/contact-message', {
      author: { email: BLOCKED_AS_SENT },
      content: { body: ORDINARY_BODY },
    });
    await settle();
    expect(blocking.saved[0]?.detail).toMatchObject({
      blockedEmails: { score: 10, addresses: [{ address: BLOCKED, score: 10 }] },
    });
  });

  it('stores nothing the retention scrub leaves readable', async () => {
    await post(blocking.app, '/v3/classify/contact-message', {
      author: { email: BLOCKED_AS_SENT },
      content: { body: ORDINARY_BODY },
    });
    await settle();
    const scrubbed = JSON.stringify(scrubDetail(blocking.saved[0]?.detail, 'x'.repeat(32)));
    expect(scrubbed).not.toContain('spambot');
    expect(scrubbed).toContain('"domain":"gmail.com"');
  });

  it('leaves the legacy POST /message untouched', async () => {
    const request = {
      method: 'POST' as const,
      url: '/message',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-apikey': CLASSIFY_KEY,
      },
      payload: new URLSearchParams({
        message: ORDINARY_BODY,
        'fields[email]': BLOCKED_AS_SENT,
        timing: '{}',
      }).toString(),
    };
    const withoutTiming = (body: string): unknown => {
      const { timing: unusedTiming, ...rest } = JSON.parse(body) as Record<string, unknown>;
      return rest;
    };
    const blocked = await blocking.app.inject(request);
    const unblocked = await clean.app.inject(request);
    expect(blocked.statusCode).toBe(200);
    expect(withoutTiming(blocked.body)).toEqual(withoutTiming(unblocked.body));
    expect(blocked.body).not.toContain('blocked');
  });
});
