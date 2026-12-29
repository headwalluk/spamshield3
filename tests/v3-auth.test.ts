/**
 * /v3 foundation: Bearer auth, scopes, problem responses, JSON-only bodies.
 *
 * Runs without a database: `buildApp` and `v3Access` take a fake `V3KeyStore`.
 */

import Fastify, { type FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import { emptyLicence, type LicenceRow, type LicenceStore } from '../src/http/licence.js';
import { startTiming } from '../src/http/responder.js';
import { SILENT_LOGGER } from '../src/logger.js';
import type { AllowListManager } from '../src/reputation/allow-list.js';
import {
  ANY_KEY,
  PUBLIC,
  V3_ROUTE_ACCESS,
  bearerTokenFrom,
  requireMeteredScope,
  requireScope,
  v3Access,
  type InactiveKeyReason,
  type KeyRecord,
  type V3KeyStore,
} from '../src/v3/auth.js';
import { isV3Path } from '../src/v3/index.js';
import { rateLimitHeaders, secondsUntilUtcMidnight } from '../src/v3/quota.js';
import { createClassifierRegistry } from '../src/scoring/message-checker.js';
import { createMemorySiteStore } from './fakes/site-store.js';
import { emptyLookups } from './fixtures/empty-lookups.js';

const CLASSIFY_KEY = `ss_${'C'.repeat(40)}`;
const LEGACY_SHAPED_KEY = 'L'.repeat(32);
const UNKNOWN_KEY = `ss_${'U'.repeat(40)}`;
const EXHAUSTED_KEY = `ss_${'X'.repeat(40)}`;
const REVOKED_KEY = `ss_${'R'.repeat(40)}`;
const INACTIVE_ACCOUNT_KEY = `ss_${'I'.repeat(40)}`;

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

function keyRecord(scopes: string[], rowOverrides: Partial<LicenceRow> = {}): KeyRecord {
  return { row: licenceRow(rowOverrides), scopes, hint: 'ss_CCCC…CCCC', licenceTitle: 'Example' };
}

/** A key store that knows two keys, looked up by hash as the real one is. */
function fakeKeyStore(): V3KeyStore & { lookups: number } {
  const records = new Map<string, KeyRecord>([
    [hashApiKey(CLASSIFY_KEY).toString('hex'), keyRecord(['classify'])],
    [hashApiKey(LEGACY_SHAPED_KEY).toString('hex'), keyRecord([])],
    [hashApiKey(EXHAUSTED_KEY).toString('hex'), keyRecord(['classify'], { calls_made_today: 100 })],
  ]);
  const inactive = new Map<string, InactiveKeyReason>([
    [hashApiKey(REVOKED_KEY).toString('hex'), 'revoked'],
    [hashApiKey(INACTIVE_ACCOUNT_KEY).toString('hex'), 'account-inactive'],
  ]);
  const store = {
    lookups: 0,
    findByKeyHash: (keyHash: Buffer) => {
      store.lookups += 1;
      return Promise.resolve(records.get(keyHash.toString('hex')));
    },
    findInactiveReason: (keyHash: Buffer) => Promise.resolve(inactive.get(keyHash.toString('hex'))),
  };
  return store;
}

/** A bare Fastify app with one route per access level, decorated as `buildApp` does. */
function accessHarness(store: V3KeyStore): FastifyInstance {
  const app = Fastify();
  const auth = { keyStore: store, siteStore: null, autoRegisterSites: false };
  app.addHook('onRequest', async (request) => {
    request.timing = startTiming();
    request.licence = emptyLicence();
    request.v3Key = null;
    request.site = null;
    request.logger = SILENT_LOGGER;
  });
  app.get('/open', v3Access(auth, PUBLIC), async () => ({ ok: true }));
  app.get('/any-key', v3Access(auth, ANY_KEY), async (request) => ({
    licenceId: request.licence.id,
    caller: request.licence.clientHostName,
  }));
  app.get('/classify', v3Access(auth, requireScope('classify')), async () => ({ ok: true }));
  app.get('/events', v3Access(auth, requireScope('events')), async () => ({ ok: true }));
  app.get('/metered', v3Access(auth, requireMeteredScope('classify')), async () => ({ ok: true }));
  return app;
}

describe('bearerTokenFrom', () => {
  it('extracts the token, case-insensitively on the scheme', () => {
    expect(bearerTokenFrom(`Bearer ${CLASSIFY_KEY}`)).toBe(CLASSIFY_KEY);
    expect(bearerTokenFrom(`bearer ${CLASSIFY_KEY}`)).toBe(CLASSIFY_KEY);
  });

  it('is null with no header, and empty for another scheme', () => {
    expect(bearerTokenFrom(undefined)).toBeNull();
    expect(bearerTokenFrom('Basic dXNlcjpwYXNz')).toBe('');
  });
});

describe('isV3Path', () => {
  it('matches /v3 and below, and nothing else', () => {
    expect(isV3Path('/v3')).toBe(true);
    expect(isV3Path('/v3/ping?x=1')).toBe(true);
    expect(isV3Path('/v30')).toBe(false);
    expect(isV3Path('/message')).toBe(false);
  });
});

describe('v3Access', () => {
  let store: ReturnType<typeof fakeKeyStore>;
  let app: FastifyInstance;

  beforeEach(() => {
    store = fakeKeyStore();
    app = accessHarness(store);
  });

  afterEach(async () => {
    await app.close();
  });

  it('lets anyone through a public route without a lookup', async () => {
    const response = await app.inject({ method: 'GET', url: '/open' });
    expect(response.statusCode).toBe(200);
    expect(store.lookups).toBe(0);
  });

  it('answers a missing key with 401 missing-credentials and a Bearer challenge', async () => {
    const response = await app.inject({ method: 'GET', url: '/any-key' });
    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.headers['www-authenticate']).toBe('Bearer');
    const body = response.json<Record<string, unknown>>();
    expect(body['type']).toBe('https://spamshield.cloud/problems/missing-credentials');
    expect(body['status']).toBe(401);
    expect(body['timing']).toBeDefined();
  });

  it('rejects X-ApiKey on /v3', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/any-key',
      headers: { 'x-apikey': LEGACY_SHAPED_KEY },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects a malformed token without a lookup', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/any-key',
      headers: { authorization: 'Bearer not-a-key' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json<Record<string, unknown>>()['type']).toMatch(/invalid-credentials$/);
    expect(response.json()).toMatchObject({ reason: 'malformed', detail: expect.any(String) });
    expect(store.lookups).toBe(0);
  });

  it.each([
    [UNKNOWN_KEY, 'unknown'],
    [REVOKED_KEY, 'revoked'],
    [INACTIVE_ACCOUNT_KEY, 'account-inactive'],
  ])('says why a well-formed key was refused (%#: %s)', async (token, reason) => {
    const response = await app.inject({
      method: 'GET',
      url: '/any-key',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
    expect(response.json()).toMatchObject({
      type: expect.stringMatching(/invalid-credentials$/),
      reason,
      detail: expect.any(String),
    });
  });

  it('falls back to unknown for a key store that cannot tell', async () => {
    const plainStore: V3KeyStore = { findByKeyHash: () => Promise.resolve(undefined) };
    const plainApp = accessHarness(plainStore);
    await plainApp.ready();
    const response = await plainApp.inject({
      method: 'GET',
      url: '/any-key',
      headers: { authorization: `Bearer ${REVOKED_KEY}` },
    });
    expect(response.json()).toMatchObject({ reason: 'unknown' });
    await plainApp.close();
  });

  it('rejects an unknown key', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/any-key',
      headers: { authorization: `Bearer ${UNKNOWN_KEY}` },
    });
    expect(response.statusCode).toBe(401);
    expect(store.lookups).toBe(1);
  });

  it('accepts an ss_ key, with the normalised caller', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/any-key',
      headers: { authorization: `Bearer ${CLASSIFY_KEY}`, 'x-caller': 'WWW.Example.com' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ licenceId: 42, caller: 'example.com' });
  });

  it('refuses a legacy key without looking it up, and says why', async () => {
    const lookupsBefore = store.lookups;
    const response = await app.inject({
      method: 'GET',
      url: '/any-key',
      headers: { authorization: `Bearer ${LEGACY_SHAPED_KEY}` },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({
      reason: 'legacy-key',
      detail: expect.stringContaining('only ss_ keys'),
    });
    expect(store.lookups).toBe(lookupsBefore);
  });

  it('admits a key holding the scope', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/classify',
      headers: { authorization: `Bearer ${CLASSIFY_KEY}` },
    });
    expect(response.statusCode).toBe(200);
  });

  it('answers a key without the scope with 403, naming it', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/events',
      headers: { authorization: `Bearer ${CLASSIFY_KEY}` },
    });
    expect(response.statusCode).toBe(403);
    const body = response.json<Record<string, unknown>>();
    expect(body['type']).toMatch(/insufficient-scope$/);
    expect(body['requiredScope']).toBe('events');
  });

  it('answers an exhausted quota on a metered route with 429 and Retry-After', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/metered',
      headers: { authorization: `Bearer ${EXHAUSTED_KEY}` },
    });
    expect(response.statusCode).toBe(429);
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
    expect(response.json<Record<string, unknown>>()['type']).toMatch(/quota-exhausted$/);
  });

  it('lets an exhausted key through an unmetered route', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/classify',
      headers: { authorization: `Bearer ${EXHAUSTED_KEY}` },
    });
    expect(response.statusCode).toBe(200);
  });

  it('meters a key with calls left', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/metered',
      headers: { authorization: `Bearer ${CLASSIFY_KEY}` },
    });
    expect(response.statusCode).toBe(200);
  });

  it('answers a failing store with 503, not a 401', async () => {
    const failing = accessHarness({ findByKeyHash: () => Promise.reject(new Error('db down')) });
    const response = await failing.inject({
      method: 'GET',
      url: '/any-key',
      headers: { authorization: `Bearer ${CLASSIFY_KEY}` },
    });
    expect(response.statusCode).toBe(503);
    await failing.close();
  });
});

describe('the /v3 plugin in buildApp', () => {
  const legacyLookups: string[] = [];
  const licenceStore: LicenceStore = {
    findByApiKey: (key) => {
      legacyLookups.push(key);
      return Promise.resolve(undefined);
    },
  };
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({
      ...testAppOptions(),
      licenceStore,
      v3KeyStore: fakeKeyStore(),
      siteStore: createMemorySiteStore(),
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves GET /v3/ping without a key, with timing', async () => {
    const response = await app.inject({ method: 'GET', url: '/v3/ping' });
    expect(response.statusCode).toBe(200);
    const body = response.json<Record<string, unknown>>();
    expect(body['status']).toBe('ok');
    expect(body['timing']).toBeDefined();
  });

  it('never runs legacy key resolution on /v3', async () => {
    legacyLookups.length = 0;
    await app.inject({
      method: 'GET',
      url: '/v3/ping',
      headers: { 'x-apikey': LEGACY_SHAPED_KEY },
    });
    expect(legacyLookups).toEqual([]);
  });

  it('answers an unknown /v3 route with a 404 problem', async () => {
    const response = await app.inject({ method: 'GET', url: '/v3/nothing-here' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.json<Record<string, unknown>>()['timing']).toBeDefined();
  });

  it('refuses a form-encoded body with 415', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v3/ping',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'message=hello',
    });
    expect(response.statusCode).toBe(415);
    expect(response.json<Record<string, unknown>>()['type']).toMatch(/unsupported-media-type$/);
  });

  it('leaves legacy 404s in the legacy shape', async () => {
    const response = await app.inject({ method: 'GET', url: '/no-such-legacy-route' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).not.toMatch(/problem\+json/);
  });
});

describe('quota headers', () => {
  it('counts the seconds to the next UTC midnight', () => {
    expect(secondsUntilUtcMidnight(new Date('2026-10-30T23:59:00Z'))).toBe(60);
    expect(secondsUntilUtcMidnight(new Date('2026-10-30T00:00:00Z'))).toBe(86_400);
  });

  it('reports limit, remaining and reset for a metered licence', () => {
    const licence = {
      ...emptyLicence(),
      id: 42,
      dailyQuota: 100,
      callsRemaining: 97,
    };
    expect(rateLimitHeaders(licence, new Date('2026-10-30T23:00:00Z'))).toEqual({
      'RateLimit-Limit': '100',
      'RateLimit-Remaining': '97',
      'RateLimit-Reset': '3600',
    });
  });

  it('sends nothing for no licence, an unmetered one or an admin', () => {
    const now = new Date();
    expect(rateLimitHeaders(emptyLicence(), now)).toEqual({});
    expect(rateLimitHeaders({ ...emptyLicence(), id: 1, isUnmetered: true }, now)).toEqual({});
    expect(rateLimitHeaders({ ...emptyLicence(), id: 1, isAdmin: true }, now)).toEqual({});
  });
});

describe('V3_ROUTE_ACCESS', () => {
  let app: FastifyInstance;
  const registeredV3Routes: string[] = [];

  beforeAll(async () => {
    const lookups = emptyLookups();
    const meter = { record: () => Promise.resolve() };
    app = buildApp({
      ...testAppOptions(),
      v3KeyStore: fakeKeyStore(),
      siteStore: createMemorySiteStore(),
      scoring: {
        classifiers: createClassifierRegistry(lookups, {
          senderIpReputation: { slug: 'sender-ip-reputation', scan: () => undefined },
        }),
        lookups,
        meter,
        eventLogger: { logIpEvent: () => Promise.resolve() },
      },
      reputationRoutes: {
        reputation: { getIpAddressReputation: () => Promise.reject(new Error('not used')) },
        eventLogger: { logIpEvent: () => Promise.resolve() },
        allowList: {} as AllowListManager,
        meter,
        auditReset: () => undefined,
      },
    });
    app.addHook('onRoute', (route) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        if (route.url.startsWith('/v3/') && method !== 'HEAD' && method !== 'OPTIONS') {
          registeredV3Routes.push(`${method} ${route.url}`);
        }
      }
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(V3_ROUTE_ACCESS)('$method $path is registered', ({ method, path }) => {
    expect(app.hasRoute({ method: method as 'GET', url: path })).toBe(true);
  });

  it('lists every registered /v3 route', () => {
    const listed = V3_ROUTE_ACCESS.map((entry) => `${entry.method} ${entry.path}`);
    expect(registeredV3Routes.length).toBeGreaterThan(0);
    expect(registeredV3Routes.filter((route) => !listed.includes(route))).toEqual([]);
  });
});
