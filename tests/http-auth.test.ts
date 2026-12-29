/** Who may call each legacy route. Runs without a database, on a fake `LicenceStore`. */

import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import {
  emptyLicence,
  failIfCantMakeCalls,
  failIfNoLicence,
  failIfNotAdmin,
  resolveLicence,
  sanitiseApiKey,
  sanitiseCallerHost,
  type Licence,
  type LicenceRow,
  type LicenceStore,
} from '../src/http/licence.js';
import { ROUTE_TIERS, Tier } from '../src/http/guards.js';
import { startTiming } from '../src/http/responder.js';
import { SILENT_LOGGER } from '../src/logger.js';

/** A licence row as the query would return it. Defaults to an ordinary customer. */
function rowFor(overrides: Partial<LicenceRow> = {}): LicenceRow {
  return {
    licence_id: 42,
    api_key_id: 7,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 3,
    daily_call_quota: 10000,
    ...overrides,
  };
}

function storeReturning(row: LicenceRow | undefined): LicenceStore {
  return { findByApiKey: () => Promise.resolve(row) };
}

/** Drive `resolveLicence` without an HTTP server. */
async function resolve(
  store: LicenceStore,
  headers: Record<string, string> = {},
  body: Record<string, unknown> = {},
  warnings: string[] = [],
): Promise<Licence> {
  const request = {
    timing: startTiming(),
    licence: emptyLicence(),
    headers,
    body,
    socket: { remoteAddress: '198.51.100.9' },
    logger: { ...SILENT_LOGGER, warn: (message: string) => warnings.push(message) },
  } as never;

  const reply = {
    code: () => reply,
    send: () => reply,
    header: () => reply,
  } as never;

  await resolveLicence(store, request, reply);
  return (request as { licence: Licence }).licence;
}

describe('api key sanitising', () => {
  it('strips everything outside the stored alphabet', () => {
    // ⚠ The reason `ss3 api-key create` may only emit mixed-case alphanumerics:
    // a key containing anything else could never match its own row.
    expect(sanitiseApiKey('abc-DEF_123 xyz!')).toBe('abcDEF123xyz');
  });

  it('leaves a well-formed key untouched', () => {
    const key = 'aB3'.repeat(10) + 'xy';
    expect(sanitiseApiKey(key)).toBe(key);
  });
});

describe('caller host normalising', () => {
  it('strips a leading www.', () => {
    expect(sanitiseCallerHost('www.example.com')).toBe('example.com');
  });

  it('keeps dots, hyphens and underscores', () => {
    expect(sanitiseCallerHost('sub-domain_1.example.co.uk')).toBe('sub-domain_1.example.co.uk');
  });

  it('removes characters outside the allowed set', () => {
    expect(sanitiseCallerHost('exa mple.com/path?x=1')).toBe('example.compathx1');
  });

  it('does NOT lower-case, so an upper-case www. survives', () => {
    // ⚠ ss2 compares the first four characters against 'www.' case-sensitively
    // and never folds case, so this keeps its prefix. Reproduced rather than
    // tidied: the value is stored against logged events and used as the default
    // always-allow group name, so folding it would fragment existing groups.
    expect(sanitiseCallerHost('WWW.Example.COM')).toBe('WWW.Example.COM');
  });

  it('leaves a bare "www." alone, being exactly four characters', () => {
    // The strip is guarded on length > 4, not >= 4.
    expect(sanitiseCallerHost('www.')).toBe('www.');
  });
});

describe('licence resolution', () => {
  it('leaves the empty licence in place when no key is sent', async () => {
    // ⚠ Not an error. Tier 1 routes must answer without a key, so resolution
    // never rejects — the per-tier gates do.
    const licence = await resolve(storeReturning(rowFor()));
    expect(licence.id).toBe(0);
    expect(licence.apiKey).toBe('');
    expect(licence.isActive).toBe(false);
  });

  it('leaves the empty licence in place when the key is unrecognised', async () => {
    const licence = await resolve(storeReturning(undefined), { 'x-apikey': 'B'.repeat(32) });
    expect(licence.id).toBe(0);
    expect(licence.canMakeCalls).toBe(false);
  });

  it('resolves a valid key from the X-ApiKey header', async () => {
    const licence = await resolve(storeReturning(rowFor()), { 'x-apikey': 'A'.repeat(32) });
    expect(licence.id).toBe(42);
    expect(licence.apiKeyId).toBe(7);
    expect(licence.isActive).toBe(true);
    expect(licence.language).toBe('en');
  });

  it('falls back to an apikey field in the body', async () => {
    const licence = await resolve(storeReturning(rowFor()), {}, { apikey: 'A'.repeat(32) });
    expect(licence.id).toBe(42);
  });

  it('prefers the header over the body', async () => {
    const seen: string[] = [];
    const store: LicenceStore = {
      findByApiKey: (key) => {
        seen.push(key);
        return Promise.resolve(rowFor());
      },
    };
    await resolve(
      store,
      { 'x-apikey': 'HEADER'.padEnd(32, 'x') },
      { apikey: 'BODY'.padEnd(32, 'y') },
    );
    expect(seen).toEqual(['HEADER'.padEnd(32, 'x')]);
  });

  it('warns when a key matched by plaintext rather than hash', async () => {
    const warnings: string[] = [];
    const licence = await resolve(
      storeReturning(rowFor({ matched_by_plaintext: true })),
      { 'x-apikey': 'A'.repeat(32) },
      {},
      warnings,
    );
    expect(licence.id).toBe(42);
    expect(warnings).toEqual([expect.stringMatching(/ss3 api-key rehash/)]);
  });

  it('does not warn on an ordinary hash match', async () => {
    const warnings: string[] = [];
    await resolve(storeReturning(rowFor()), { 'x-apikey': 'A'.repeat(32) }, {}, warnings);
    expect(warnings).toEqual([]);
  });

  it('computes callsRemaining by subtraction', async () => {
    const licence = await resolve(
      storeReturning(rowFor({ calls_made_today: 40, daily_call_quota: 100 })),
      { 'x-apikey': 'A'.repeat(32) },
    );
    expect(licence.callsRemaining).toBe(60);
    expect(licence.canMakeCalls).toBe(true);
  });

  it('pins an unmetered licence at its full quota', async () => {
    // ⚠ Not decremented — the number the caller sees never moves, and
    // `GET /account` reports it.
    const licence = await resolve(
      storeReturning(rowFor({ is_unmetered: 1, calls_made_today: 900, daily_call_quota: 100 })),
      { 'x-apikey': 'A'.repeat(32) },
    );
    expect(licence.callsRemaining).toBe(100);
    expect(licence.canMakeCalls).toBe(true);
  });

  it('exhausts an ordinary licence that has used its quota', async () => {
    const licence = await resolve(
      storeReturning(rowFor({ calls_made_today: 100, daily_call_quota: 100 })),
      { 'x-apikey': 'A'.repeat(32) },
    );
    expect(licence.callsRemaining).toBe(0);
    expect(licence.canMakeCalls).toBe(false);
  });

  it('lets an admin make calls even with the quota exhausted', async () => {
    const licence = await resolve(
      storeReturning(rowFor({ is_admin: 1, calls_made_today: 500, daily_call_quota: 100 })),
      { 'x-apikey': 'A'.repeat(32) },
    );
    expect(licence.callsRemaining).toBe(-400);
    expect(licence.canMakeCalls).toBe(true);
  });

  it('records the normalised caller host', async () => {
    const licence = await resolve(storeReturning(rowFor()), {
      'x-apikey': 'A'.repeat(32),
      'x-caller': 'www.example.com',
    });
    expect(licence.clientHostName).toBe('example.com');
  });

  it('falls back to the caller address when no X-Caller is sent', async () => {
    const licence = await resolve(storeReturning(rowFor()), { 'x-apikey': 'A'.repeat(32) });
    expect(licence.clientHostName).toBe('198.51.100.9');
  });
});

// ── The gates ──────────────────────────────────────────────────────────────

/** Drive one guard against a licence and report what it did. */
async function runGuard(
  guard: (request: never, reply: never) => Promise<boolean>,
  licence: Licence,
): Promise<{ passed: boolean; status?: number; error?: string }> {
  let status: number | undefined;
  let body: { error?: string } | undefined;

  const reply = {
    code(value: number) {
      status = value;
      return reply;
    },
    send(value: { error?: string }) {
      body = value;
      return reply;
    },
    header: () => reply,
  };

  const request = { timing: startTiming(), licence } as never;
  const passed = await guard(request, reply as never);

  return {
    passed,
    ...(status === undefined ? {} : { status }),
    ...(body?.error ? { error: body.error } : {}),
  };
}

function licenceFor(overrides: Partial<Licence> = {}): Licence {
  return { ...emptyLicence(), ...overrides };
}

describe('failIfNoLicence (Tier 2)', () => {
  it('rejects a request with no key', async () => {
    const outcome = await runGuard(failIfNoLicence, licenceFor());
    expect(outcome).toMatchObject({ passed: false, status: 401, error: 'No API Key specified' });
  });

  it('admits a resolved, active licence', async () => {
    const outcome = await runGuard(
      failIfNoLicence,
      licenceFor({ apiKey: 'A'.repeat(32), isActive: true }),
    );
    expect(outcome.passed).toBe(true);
  });

  it('admits an admin before looking at the key at all', async () => {
    const outcome = await runGuard(failIfNoLicence, licenceFor({ isAdmin: true }));
    expect(outcome.passed).toBe(true);
  });
});

describe('failIfCantMakeCalls (Tier 3)', () => {
  it("reproduces ss2's 'pcalls' typo verbatim", async () => {
    // ⚠ Caller-visible output. A client may already match on this string, so it
    // is contract until a deliberate, co-ordinated change says otherwise.
    const outcome = await runGuard(failIfCantMakeCalls, licenceFor());
    expect(outcome).toMatchObject({
      passed: false,
      status: 401,
      error: 'No more API pcalls available today.',
    });
  });

  it('admits a licence with calls remaining', async () => {
    const outcome = await runGuard(failIfCantMakeCalls, licenceFor({ canMakeCalls: true }));
    expect(outcome.passed).toBe(true);
  });
});

describe('failIfNotAdmin (Tier 4)', () => {
  it('rejects a valid non-admin licence', async () => {
    // ⚠ ss2 defines failIfNotAdmin twice; the *second* wins. This asserts the
    // second one's message — the dead first definition answers "Licence is not
    // active", which would be the tell if the wrong one had been ported.
    const outcome = await runGuard(
      failIfNotAdmin,
      licenceFor({ apiKey: 'A'.repeat(32), isActive: true, canMakeCalls: true }),
    );
    expect(outcome).toMatchObject({ passed: false, status: 401, error: 'Not authorised.' });
  });

  it('admits an admin', async () => {
    const outcome = await runGuard(failIfNotAdmin, licenceFor({ isAdmin: true }));
    expect(outcome.passed).toBe(true);
  });

  it('admits a magic licence', async () => {
    const outcome = await runGuard(failIfNotAdmin, licenceFor({ isMagic: true }));
    expect(outcome.passed).toBe(true);
  });
});

// ── The route → tier mapping ───────────────────────────────────────────────

describe('route tier mapping', () => {
  /**
   * The table from ss2's `docs/api.md`, transcribed independently of
   * `ROUTE_TIERS` so this compares two sources rather than restating one.
   */
  const EXPECTED: Record<string, string> = {
    'GET /': Tier.Public,
    'GET /ping': Tier.Public,
    'GET /status': Tier.Resolved,
    'GET /message': Tier.Resolved,
    'GET /status/bad-countries': Tier.Valid,
    'GET /bad-field': Tier.Valid,
    'GET /country': Tier.Valid,
    'GET /message/classifier': Tier.Valid,
    'GET /account': Tier.Valid,
    'GET /ip/allow': Tier.Valid,
    'GET /ip/allow/:groupName': Tier.Valid,
    'POST /ip/allow': Tier.Valid,
    'POST /ip/allow/:groupName': Tier.Valid,
    'POST /ips': Tier.Quota,
    'GET /ip/:ipAddress': Tier.Quota,
    'POST /ip/:ipAddress': Tier.Quota,
    'POST /message': Tier.Quota,
    'POST /ip/:ipAddress/reset': Tier.Admin,
    'GET /bad-networks': Tier.Admin,
  };

  it("matches ss2's documented tier table exactly", () => {
    const actual = Object.fromEntries(
      ROUTE_TIERS.map((route) => [`${route.method} ${route.path}`, route.tier]),
    );
    expect(actual).toEqual(EXPECTED);
  });

  it('covers every route ss2 exposes, with none invented', () => {
    expect(ROUTE_TIERS).toHaveLength(Object.keys(EXPECTED).length);
  });
});

// ── End to end, through the real app ───────────────────────────────────────

describe('auth through the built app', () => {
  let app: FastifyInstance;

  afterEach(async () => {
    await app?.close();
  });

  it('serves the public tier with no key at all', async () => {
    app = buildApp({ ...testAppOptions(), licenceStore: storeReturning(undefined) });
    await app.ready();

    const response = await app.inject({ method: 'GET', url: '/ping' });
    expect(response.statusCode).toBe(200);
  });

  it('sets Cache-Control: no-store on every response', async () => {
    app = buildApp({ ...testAppOptions(), licenceStore: storeReturning(undefined) });
    await app.ready();

    const response = await app.inject({ method: 'GET', url: '/ping' });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('500s when the licence lookup throws, rather than serving unauthenticated', async () => {
    // ⚠ Fail closed. A database failure must never silently downgrade a request
    // to the empty licence — that would turn an outage into an auth bypass.
    app = buildApp({
      ...testAppOptions(),
      licenceStore: { findByApiKey: () => Promise.reject(new Error('db down')) },
    });
    await app.ready();

    const response = await app.inject({
      method: 'GET',
      url: '/ping',
      headers: { 'x-apikey': 'A'.repeat(32) },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ error: 'Internal error' });
  });
});
