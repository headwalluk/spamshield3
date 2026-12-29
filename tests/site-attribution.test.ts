/**
 * Site attribution: pins, ownership, fleet keys, auto-registration, and the legacy hook.
 */

import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import type { LicenceRow, LicenceStore } from '../src/http/licence.js';
import {
  attributeSite,
  attributionKeyFrom,
  type AttributionKey,
  type SiteStore,
} from '../src/sites/attribution.js';
import { createMemorySiteStore } from './fakes/site-store.js';

const ACCOUNT_KEY: AttributionKey = {
  accountId: 42,
  pinnedSiteId: null,
  isFleet: false,
  maxSites: null,
};
const REGISTER = { autoRegister: true };

function seededStore(): ReturnType<typeof createMemorySiteStore> {
  return createMemorySiteStore([
    { id: 1, accountId: 42, domain: 'example.com' },
    { id: 2, accountId: 77, domain: 'other.org', isStale: true },
  ]);
}

describe('attributeSite', () => {
  it('uses the pin and ignores X-Caller', async () => {
    const store = seededStore();
    const attribution = await attributeSite(
      store,
      { ...ACCOUNT_KEY, pinnedSiteId: 1 },
      'other.org',
      REGISTER,
    );
    expect(attribution).toEqual({
      site: { id: 1, accountId: 42, domain: 'example.com' },
      outcome: 'pinned',
    });
  });

  it('attributes nothing when the pinned site has gone', async () => {
    const attribution = await attributeSite(
      seededStore(),
      { ...ACCOUNT_KEY, pinnedSiteId: 99 },
      'example.com',
      REGISTER,
    );
    expect(attribution).toEqual({ site: null, outcome: 'pin-missing' });
  });

  it("attributes the account's own site, normalising X-Caller", async () => {
    const attribution = await attributeSite(
      seededStore(),
      ACCOUNT_KEY,
      'https://WWW.Example.com/contact',
      REGISTER,
    );
    expect(attribution.outcome).toBe('owned');
    expect(attribution.site?.id).toBe(1);
  });

  it('attributes nothing for a server name or a missing header', async () => {
    const store = seededStore();
    expect(await attributeSite(store, ACCOUNT_KEY, 'web7', REGISTER)).toEqual({
      site: null,
      outcome: 'no-domain',
    });
    expect((await attributeSite(store, ACCOUNT_KEY, undefined, REGISTER)).outcome).toBe(
      'no-caller',
    );
    expect((await attributeSite(store, ACCOUNT_KEY, 'https://www.', REGISTER)).outcome).toBe(
      'no-caller',
    );
    expect((await attributeSite(store, ACCOUNT_KEY, '198.51.100.7', REGISTER)).outcome).toBe(
      'no-domain',
    );
    expect(store.sites.size).toBe(2);
  });

  it("leaves another account's site with its first owner", async () => {
    const store = seededStore();
    const attribution = await attributeSite(store, ACCOUNT_KEY, 'other.org', REGISTER);
    expect(attribution).toEqual({ site: null, outcome: 'claimed-by-other' });
    expect(store.sites.get(2)?.accountId).toBe(77);
  });

  it("lets a fleet key name another account's site, which keeps its owner", async () => {
    const store = seededStore();
    const attribution = await attributeSite(
      store,
      { ...ACCOUNT_KEY, isFleet: true },
      'other.org',
      REGISTER,
    );
    expect(attribution).toEqual({
      site: { id: 2, accountId: 77, domain: 'other.org' },
      outcome: 'fleet',
    });
  });

  it("registers an unknown domain under the key's account", async () => {
    const store = seededStore();
    const attribution = await attributeSite(store, ACCOUNT_KEY, 'new-site.co.uk', REGISTER);
    expect(attribution.outcome).toBe('registered');
    expect(attribution.site).toMatchObject({ accountId: 42, domain: 'new-site.co.uk' });
    expect(store.sites.size).toBe(3);
  });

  it('registers nothing when auto-registration is off', async () => {
    const store = seededStore();
    const attribution = await attributeSite(store, ACCOUNT_KEY, 'new-site.co.uk', {
      autoRegister: false,
    });
    expect(attribution).toEqual({ site: null, outcome: 'registration-off' });
    expect(store.sites.size).toBe(2);
  });

  it('stops registering at max_sites, except for fleet keys', async () => {
    const store = seededStore();
    const capped = { ...ACCOUNT_KEY, maxSites: 1 };
    expect((await attributeSite(store, capped, 'second.com', REGISTER)).outcome).toBe('site-limit');
    expect(
      (await attributeSite(store, { ...capped, isFleet: true }, 'second.com', REGISTER)).outcome,
    ).toBe('registered');
  });

  it('keeps the first owner when another account registers the domain first', async () => {
    const store = seededStore();
    const racingStore: SiteStore = {
      ...store,
      findByDomain: () => Promise.resolve(undefined),
      create: () => Promise.resolve({ id: 9, accountId: 77, domain: 'race.com', isStale: false }),
    };
    expect(await attributeSite(racingStore, ACCOUNT_KEY, 'race.com', REGISTER)).toEqual({
      site: null,
      outcome: 'claimed-by-other',
    });
  });

  it('stamps last_seen_at only on a stale site', async () => {
    const store = seededStore();
    await attributeSite(store, ACCOUNT_KEY, 'example.com', REGISTER);
    await attributeSite(store, { ...ACCOUNT_KEY, isFleet: true }, 'other.org', REGISTER);
    expect(store.touchedSites).toEqual([2]);
  });
});

describe('attributionKeyFrom', () => {
  it('reads the site columns, defaulting rows from before them', () => {
    const row: LicenceRow = {
      licence_id: 42,
      api_key_id: 7,
      language: 'en',
      is_active: 1,
      is_admin: 0,
      is_unmetered: 0,
      calls_made_today: 0,
      daily_call_quota: 100,
    };
    expect(attributionKeyFrom(row)).toEqual(ACCOUNT_KEY);
    expect(attributionKeyFrom({ ...row, pinned_site_id: 3, is_fleet: 1, max_sites: 10 })).toEqual({
      accountId: 42,
      pinnedSiteId: 3,
      isFleet: true,
      maxSites: 10,
    });
  });
});

describe('legacy site attribution', () => {
  const LEGACY_KEY = 'K'.repeat(32);
  let app: FastifyInstance;
  let store: ReturnType<typeof createMemorySiteStore>;

  function licenceStore(overrides: Partial<LicenceRow> = {}): LicenceStore {
    return {
      findByApiKey: (apiKey) =>
        Promise.resolve(
          apiKey === LEGACY_KEY
            ? {
                licence_id: 42,
                api_key_id: 7,
                language: 'en',
                is_active: 1,
                is_admin: 0,
                is_unmetered: 0,
                calls_made_today: 0,
                daily_call_quota: 100,
                account_is_stale: 1,
                ...overrides,
              }
            : undefined,
        ),
    };
  }

  afterEach(async () => {
    await app.close();
  });

  it('registers the X-Caller site and stamps the account', async () => {
    store = seededStore();
    app = buildApp({
      ...testAppOptions(),
      licenceStore: licenceStore(),
      siteStore: store,
      autoRegisterSites: true,
    });
    const response = await app.inject({
      method: 'GET',
      url: '/ping',
      headers: { 'x-apikey': LEGACY_KEY, 'x-caller': 'www.brand-new.com' },
    });

    expect(response.json()).toEqual({ message: 'pong' });
    expect([...store.sites.values()].map((site) => site.domain)).toContain('brand-new.com');
    expect(store.touchedAccounts).toEqual([42]);
  });

  it('does not stamp an account seen within the hour', async () => {
    store = seededStore();
    app = buildApp({
      ...testAppOptions(),
      licenceStore: licenceStore({ account_is_stale: 0 }),
      siteStore: store,
      autoRegisterSites: true,
    });
    await app.inject({
      method: 'GET',
      url: '/ping',
      headers: { 'x-apikey': LEGACY_KEY, 'x-caller': 'example.com' },
    });
    expect(store.touchedAccounts).toEqual([]);
  });

  it('answers normally when attribution fails', async () => {
    const failingStore: SiteStore = {
      ...seededStore(),
      findByDomain: () => Promise.reject(new Error('sites down')),
    };
    app = buildApp({
      ...testAppOptions(),
      licenceStore: licenceStore(),
      siteStore: failingStore,
      autoRegisterSites: true,
    });
    const response = await app.inject({
      method: 'GET',
      url: '/ping',
      headers: { 'x-apikey': LEGACY_KEY, 'x-caller': 'example.com' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ message: 'pong' });
  });

  it('does not attribute an unrecognised key', async () => {
    store = seededStore();
    app = buildApp({
      ...testAppOptions(),
      licenceStore: licenceStore(),
      siteStore: store,
      autoRegisterSites: true,
    });
    await app.inject({
      method: 'GET',
      url: '/ping',
      headers: { 'x-apikey': 'U'.repeat(32), 'x-caller': 'unknown-key.com' },
    });
    expect(store.sites.size).toBe(2);
    expect(store.touchedAccounts).toEqual([]);
  });
});
