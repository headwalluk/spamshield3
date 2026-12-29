/**
 * /v3 discovery and account: capabilities, kind specs, and GET /v3/account.
 */

import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import type { LicenceRow } from '../src/http/licence.js';
import type { AttributionOutcome } from '../src/sites/attribution.js';
import type { KeyRecord, V3KeyStore } from '../src/v3/auth.js';
import { isKindEnabled, type KindSpec } from '../src/v3/kinds.js';
import { callerReasonFor } from '../src/v3/routes/account.js';
import { packageMeta } from '../src/package-meta.js';
import { createMemorySiteStore } from './fakes/site-store.js';

const ACCOUNT_KEY = `ss_${'A'.repeat(40)}`;
const UNMETERED_KEY = `ss_${'M'.repeat(40)}`;
const PINNED_KEY = `ss_${'P'.repeat(40)}`;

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

function keyStore(): V3KeyStore {
  const records = new Map<string, KeyRecord>([
    [
      hashApiKey(ACCOUNT_KEY).toString('hex'),
      {
        row: licenceRow(),
        scopes: ['classify', 'events'],
        hint: 'ss_AAAA…AAAA',
        licenceTitle: 'Example Ltd',
      },
    ],
    [
      hashApiKey(UNMETERED_KEY).toString('hex'),
      {
        row: licenceRow({ is_unmetered: 1, api_key_id: 8 }),
        scopes: [],
        hint: null,
        licenceTitle: null,
      },
    ],
    [
      hashApiKey(PINNED_KEY).toString('hex'),
      {
        row: licenceRow({ api_key_id: 9, pinned_site_id: 6 }),
        scopes: ['classify'],
        hint: 'ss_PPPP…PPPP',
        licenceTitle: 'Example Ltd',
      },
    ],
  ]);
  return { findByKeyHash: (keyHash) => Promise.resolve(records.get(keyHash.toString('hex'))) };
}

const SAMPLE_KIND: KindSpec = {
  kind: 'sample',
  specVersion: 2,
  title: 'Sample',
  description: 'A kind for tests',
  requestSchema: { type: 'object' },
  signals: [
    { name: 'honeypotTriggered', type: 'boolean', description: 'A hidden field was filled' },
  ],
  policy: ['countryRestriction'],
  thresholds: { ham: -0.2, spam: 2.9 },
  bodyLimitBytes: 102_400,
  spamEvent: 'spam',
  guidance: { ham: 'Publish', neutral: 'Moderate', spam: 'Discard' },
};

describe('/v3 discovery and account', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({
      ...testAppOptions(),
      v3KeyStore: keyStore(),
      v3KindSpecs: [SAMPLE_KIND],
      siteStore: createMemorySiteStore([
        { id: 5, accountId: 42, domain: 'example.com' },
        { id: 6, accountId: 42, domain: 'shop.example.com' },
        { id: 8, accountId: 77, domain: 'other.example' },
      ]),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('describes the server without a key', async () => {
    const response = await app.inject({ method: 'GET', url: '/v3/capabilities' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('public, max-age=3600');
    const body = response.json<Record<string, Record<string, unknown>>>();
    expect(body['timing']).toBeDefined();
    expect(body['server']).toMatchObject({ name: 'SpamShield', version: packageMeta.version });
    expect(body['api']).toEqual({ version: '3', deprecatedPrefixes: [] });
    expect(body['auth']).toMatchObject({ schemes: ['bearer'] });
    expect(body['kinds']).toEqual([{ kind: 'sample', specVersion: 2, enabled: true }]);
    expect(body['limits']).toMatchObject({ ipv6BadNetworkMatching: false });
  });

  it('omits instance and keyUrl when they are not configured', async () => {
    const body = (await app.inject({ method: 'GET', url: '/v3/capabilities' })).json<
      Record<string, Record<string, unknown>>
    >();
    expect(body['server']).not.toHaveProperty('instance');
    expect(body['auth']).not.toHaveProperty('keyUrl');
  });

  it('serves a kind spec without a key', async () => {
    const response = await app.inject({ method: 'GET', url: '/v3/kinds/sample' });
    expect(response.statusCode).toBe(200);
    const body = response.json<Record<string, unknown>>();
    expect(body).toMatchObject({ kind: 'sample', specVersion: 2, enabled: true });
    expect(body['requestSchema']).toEqual({ type: 'object' });
    expect(body['guidance']).toEqual(SAMPLE_KIND.guidance);
  });

  it('answers an unknown kind with a 404 problem pointing at capabilities', async () => {
    const response = await app.inject({ method: 'GET', url: '/v3/kinds/email' });
    expect(response.statusCode).toBe(404);
    expect(response.json<Record<string, unknown>>()['detail']).toMatch(/capabilities/);
  });

  it('requires a key for the account', async () => {
    const response = await app.inject({ method: 'GET', url: '/v3/account' });
    expect(response.statusCode).toBe(401);
  });

  it('reports the account, quota, key and caller', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v3/account',
      headers: { authorization: `Bearer ${ACCOUNT_KEY}`, 'x-caller': 'www.example.com' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['ratelimit-limit']).toBe('100');
    expect(response.headers['ratelimit-remaining']).toBe('97');
    const body = response.json<Record<string, Record<string, unknown>>>();
    expect(body['account']).toMatchObject({
      id: 42,
      title: 'Example Ltd',
      isActive: true,
      isAdmin: false,
      quota: { isLimited: true, daily: 100, usedToday: 3, remaining: 97 },
      sites: [
        { id: 5, domain: 'example.com', title: null, isDev: false },
        { id: 6, domain: 'shop.example.com', title: null, isDev: false },
      ],
    });
    expect(body['key']).toEqual({
      id: 7,
      hint: 'ss_AAAA…AAAA',
      scopes: ['classify', 'events'],
      site: null,
    });
    expect(body['caller']).toEqual({
      domain: 'example.com',
      site: { id: 5, domain: 'example.com' },
      reason: 'attributed',
    });
  });

  it("reports a pinned key's site, whatever X-Caller says", async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v3/account',
      headers: { authorization: `Bearer ${PINNED_KEY}`, 'x-caller': 'example.com' },
    });
    const body = response.json<Record<string, Record<string, unknown>>>();
    expect(body['key']?.['site']).toEqual({ id: 6, domain: 'shop.example.com' });
    expect(body['caller']?.['site']).toEqual({ id: 6, domain: 'shop.example.com' });
    expect(body['caller']?.['reason']).toBe('pinned');
  });

  it.each([
    ['unregistered.example', 'not-registered'],
    ['web7', 'not-a-domain'],
    ['other.example', 'owned-elsewhere'],
  ])('says why X-Caller %s was not attributed', async (caller, reason) => {
    const response = await app.inject({
      method: 'GET',
      url: '/v3/account',
      headers: { authorization: `Bearer ${ACCOUNT_KEY}`, 'x-caller': caller },
    });
    const body = response.json<Record<string, Record<string, unknown>>>();
    expect(body['caller']).toMatchObject({ site: null, reason });
  });

  it('leaves other responses no-store', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v3/account',
      headers: { authorization: `Bearer ${ACCOUNT_KEY}` },
    });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('reports an unmetered account without remaining calls or RateLimit headers', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v3/account',
      headers: { authorization: `Bearer ${UNMETERED_KEY}` },
    });
    expect(response.headers['ratelimit-limit']).toBeUndefined();
    const body = response.json<Record<string, Record<string, unknown>>>();
    expect(body['account']?.['quota']).toMatchObject({ isLimited: false, remaining: null });
    expect(body['caller']).toEqual({ domain: null, site: null, reason: 'no-caller' });
  });
});

describe('callerReasonFor', () => {
  it('maps every attribution outcome, and a skipped attribution', () => {
    const outcomes: Array<[AttributionOutcome | null, string]> = [
      ['owned', 'attributed'],
      ['registered', 'attributed'],
      ['fleet', 'attributed'],
      ['pinned', 'pinned'],
      ['pin-missing', 'pin-missing'],
      ['no-caller', 'no-caller'],
      ['no-domain', 'not-a-domain'],
      ['registration-off', 'not-registered'],
      ['site-limit', 'site-limit'],
      ['claimed-by-other', 'owned-elsewhere'],
      [null, 'not-checked'],
    ];
    expect(outcomes.map(([outcome]) => callerReasonFor(outcome))).toEqual(
      outcomes.map(([, reason]) => reason),
    );
  });
});

describe('isKindEnabled', () => {
  it('is false only for a listed kind', () => {
    expect(isKindEnabled('email', ['email', 'order'])).toBe(false);
    expect(isKindEnabled('comment', ['email', 'order'])).toBe(true);
  });
});
