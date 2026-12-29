/**
 * Provisioning: the rules a shop works within, the routes, and the key refusals on both APIs.
 *
 * Runs without a database: the service and `buildApp` take in-memory stores.
 */

import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import {
  emptyLicence,
  keyRefusalFor,
  resolveLicence,
  type Licence,
  type LicenceRow,
} from '../src/http/licence.js';
import { startTiming } from '../src/http/responder.js';
import {
  createProvisioningService,
  type ProvisioningCaps,
  type ProvisioningContext,
} from '../src/provisioning/service.js';
import type { KeyRecord, V3KeyStore } from '../src/v3/auth.js';
import {
  createMemoryProvisioningStore,
  type MemoryProvisioningStore,
} from './fakes/provisioning-store.js';
import { createMemorySiteStore } from './fakes/site-store.js';
import { SILENT_LOGGER } from '../src/logger.js';

const SHOP_ACCOUNT_ID = 51;
const OTHER_SHOP_ACCOUNT_ID = 52;
const TODAY = '2026-11-08';
const CAPS: ProvisioningCaps = { maxAccountsPerDay: 20, maxChangesPerDay: 100, maxKeysPerDay: 200 };

function contextFor(provisionerAccountId = SHOP_ACCOUNT_ID): ProvisioningContext {
  return { provisionerAccountId, apiKeyId: 9, sourceAddress: '203.0.113.6', today: TODAY };
}

describe('provisioning service: accounts', () => {
  let store: MemoryProvisioningStore;
  let service: ReturnType<typeof createProvisioningService>;

  beforeEach(() => {
    store = createMemoryProvisioningStore();
    service = createProvisioningService(store, CAPS);
  });

  it('creates an account with its plan’s limits, and logs it', async () => {
    const outcome = await service.putAccount(contextFor(), 'cust-1', {
      email: 'Owner@Example.com',
      name: 'Example Ltd',
      plan: 'freelancer',
    });

    expect(outcome.ok && outcome.status).toBe(201);
    expect(outcome.ok && outcome.value).toMatchObject({
      ref: 'cust-1',
      email: 'owner@example.com',
      plan: { name: 'freelancer', isCustom: false },
      limits: { dailyQuota: 50, maxSites: 20, maxKeys: 20 },
      state: 'active',
      isSuspended: false,
    });
    expect(store.entries.map((entry) => entry.action)).toEqual(['account-created']);
    expect(store.entries[0]?.sourceAddress).toBe('203.0.113.6');
  });

  it('is idempotent: the same PUT again changes and logs nothing', async () => {
    const request = { email: 'owner@example.com', plan: 'freelancer' };
    await service.putAccount(contextFor(), 'cust-1', request);
    const again = await service.putAccount(contextFor(), 'cust-1', request);

    expect(again.ok && again.status).toBe(200);
    expect(store.accounts.size).toBe(1);
    expect(store.entries).toHaveLength(1);
  });

  it('requires an email address and a plan to create', async () => {
    const outcome = await service.putAccount(contextFor(), 'cust-1', {});
    expect(!outcome.ok && outcome.problem).toBe('validation');
    expect(!outcome.ok && outcome.extensions?.errors?.map((error) => error.path)).toEqual([
      '/email',
      '/plan',
    ]);
  });

  it('hides another provisioner’s accounts', async () => {
    await service.putAccount(contextFor(), 'cust-1', { email: 'a@example.com', plan: 'agency' });
    const outcome = await service.getAccount(contextFor(OTHER_SHOP_ACCOUNT_ID), 'cust-1');
    expect(!outcome.ok && outcome.problem).toBe('not-found');
  });

  it('applies a new plan’s limits and logs a plan change', async () => {
    await service.putAccount(contextFor(), 'cust-1', {
      email: 'a@example.com',
      plan: 'freelancer',
    });
    const outcome = await service.putAccount(contextFor(), 'cust-1', { plan: 'agency' });

    expect(outcome.ok && outcome.value.limits).toEqual({
      dailyQuota: 250,
      maxSites: 100,
      maxKeys: 100,
    });
    expect(store.entries.map((entry) => entry.action)).toEqual(['account-created', 'plan-changed']);
  });

  it('refuses a plan it may not apply, custom included', async () => {
    for (const plan of ['custom', 'enterprise']) {
      const outcome = await service.putAccount(contextFor(), 'cust-1', {
        email: 'a@example.com',
        plan,
      });
      expect(!outcome.ok && outcome.problem).toBe('plan-not-provisionable');
    }
    expect(store.accounts.size).toBe(0);
  });

  it('locks a custom account’s plan, but still lets it go on hold', async () => {
    await service.putAccount(contextFor(), 'cust-1', { email: 'a@example.com', plan: 'agency' });
    const account = [...store.accounts.values()][0];
    if (account) {
      Object.assign(account, { planId: 3, dailyQuota: 5000, maxKeys: 400 });
    }

    const change = await service.putAccount(contextFor(), 'cust-1', { plan: 'freelancer' });
    expect(!change.ok && change.problem).toBe('plan-locked');

    const sameName = await service.putAccount(contextFor(), 'cust-1', {
      plan: 'custom',
      name: 'Big Co',
    });
    expect(sameName.ok && sameName.value).toMatchObject({
      name: 'Big Co',
      plan: { name: 'custom', isCustom: true },
      limits: { dailyQuota: 5000, maxKeys: 400 },
    });

    const hold = await service.setState(contextFor(), 'cust-1', 'on-hold');
    expect(hold.ok && hold.value.state).toBe('on-hold');
  });

  it('treats an adopted account with no plan as custom', async () => {
    store.accounts.set(4710, {
      id: 4710,
      externalRef: 'legacy-4710',
      provisionerAccountId: SHOP_ACCOUNT_ID,
      email: 'old@example.com',
      name: null,
      planId: null,
      dailyQuota: 10_000,
      maxSites: null,
      maxKeys: null,
      isActive: true,
      isPaused: false,
      isBlocked: false,
    });
    const outcome = await service.putAccount(contextFor(), 'legacy-4710', { plan: 'agency' });
    expect(!outcome.ok && outcome.problem).toBe('plan-locked');
  });

  it('refuses an email address another account already has', async () => {
    await service.putAccount(contextFor(OTHER_SHOP_ACCOUNT_ID), 'x', {
      email: 'a@example.com',
      plan: 'agency',
    });
    const outcome = await service.putAccount(contextFor(), 'cust-1', {
      email: 'a@example.com',
      plan: 'agency',
    });
    expect(!outcome.ok && outcome.problem).toBe('email-taken');
  });

  it('stops creating accounts at the daily cap', async () => {
    const capped = createProvisioningService(store, { ...CAPS, maxAccountsPerDay: 2 });
    await capped.putAccount(contextFor(), 'one', { email: 'one@example.com', plan: 'agency' });
    await capped.putAccount(contextFor(), 'two', { email: 'two@example.com', plan: 'agency' });
    const third = await capped.putAccount(contextFor(), 'three', {
      email: 'three@example.com',
      plan: 'agency',
    });

    expect(!third.ok && third.problem).toBe('provisioning-cap');
    expect(store.accounts.size).toBe(2);

    const tomorrow = await capped.putAccount({ ...contextFor(), today: '2026-11-09' }, 'three', {
      email: 'three@example.com',
      plan: 'agency',
    });
    expect(tomorrow.ok).toBe(true);
  });

  it('changes state only when it differs, and logs it', async () => {
    await service.putAccount(contextFor(), 'cust-1', { email: 'a@example.com', plan: 'agency' });
    await service.setState(contextFor(), 'cust-1', 'on-hold');
    await service.setState(contextFor(), 'cust-1', 'on-hold');
    await service.setState(contextFor(), 'cust-1', 'active');

    expect(store.entries.map((entry) => entry.action)).toEqual([
      'account-created',
      'state-changed',
      'state-changed',
    ]);
  });
});

describe('provisioning service: keys', () => {
  let store: MemoryProvisioningStore;
  let service: ReturnType<typeof createProvisioningService>;

  beforeEach(async () => {
    store = createMemoryProvisioningStore();
    service = createProvisioningService(store, CAPS);
    await service.putAccount(contextFor(), 'cust-1', {
      email: 'a@example.com',
      plan: 'freelancer',
    });
  });

  it('mints a website key pinned to a new site, showing the value only once', async () => {
    const minted = await service.mintKey(contextFor(), 'cust-1', {
      mode: 'website',
      url: 'https://www.Example.com/contact/',
    });

    expect(minted.ok && minted.status).toBe(201);
    const key = minted.ok ? minted.value.key : undefined;
    expect(key?.value).toMatch(/^ss_[A-Za-z0-9]{40}$/);
    expect(key).toMatchObject({
      mode: 'website',
      label: 'example.com',
      site: { domain: 'example.com' },
    });
    expect(store.keys.get(key?.id ?? 0)?.keyHash).toEqual(hashApiKey(key?.value ?? ''));
    expect(store.keys.get(key?.id ?? 0)?.scopeNames).toEqual([
      'classify',
      'events',
      'feedback',
      'allow-list',
    ]);

    const account = await service.getAccount(contextFor(), 'cust-1');
    expect(JSON.stringify(account)).not.toContain(key?.value);
    expect(account.ok && account.value.sites).toEqual([
      { id: key?.site?.id, domain: 'example.com' },
    ]);
    expect(JSON.stringify(store.entries)).not.toContain(key?.value);
  });

  it('shortens a long domain to fit the label, and keeps it whole for the site', async () => {
    const domain = `${'a'.repeat(50)}.${'b'.repeat(50)}.example`;
    const minted = await service.mintKey(contextFor(), 'cust-1', { mode: 'website', url: domain });
    expect(minted.ok && minted.value.key.label).toBe(domain.slice(0, 100));
    expect(minted.ok && minted.value.key.site?.domain).toBe(domain);
  });

  it('reuses the account’s own site for a second key', async () => {
    await service.mintKey(contextFor(), 'cust-1', { mode: 'website', url: 'example.com' });
    await service.mintKey(contextFor(), 'cust-1', { mode: 'website', url: 'https://example.com' });
    expect(store.sites.size).toBe(1);
    expect(store.keys.size).toBe(2);
  });

  it('refuses a domain another account owns, and a URL that is not a domain', async () => {
    store.sites.set(1, { id: 1, accountId: 101, domain: 'taken.example' });
    const taken = await service.mintKey(contextFor(), 'cust-1', {
      mode: 'website',
      url: 'taken.example',
    });
    expect(!taken.ok && taken.problem).toBe('domain-taken');

    const notDomain = await service.mintKey(contextFor(), 'cust-1', {
      mode: 'website',
      url: '203.0.113.9',
    });
    expect(!notDomain.ok && notDomain.problem).toBe('validation');
  });

  it('mints a custom key with a label and normalised networks, as a legacy key when asked', async () => {
    const minted = await service.mintKey(contextFor(), 'cust-1', {
      mode: 'custom',
      label: ' Agency server ',
      legacy: true,
      allowedNetworks: ['203.0.113.7/24', '2001:db8::1', '203.0.113.0/24'],
    });

    const key = minted.ok ? minted.value.key : undefined;
    expect(key?.value).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(key).toMatchObject({
      mode: 'custom',
      label: 'Agency server',
      site: null,
      isLegacy: true,
      allowedNetworks: ['203.0.113.0/24', '2001:db8::1/128'],
    });
  });

  it('requires a label for a custom key, and rejects bad networks', async () => {
    const outcome = await service.mintKey(contextFor(), 'cust-1', {
      mode: 'custom',
      allowedNetworks: ['not-a-network', '10.0.0.0/33'],
    });
    expect(!outcome.ok && outcome.extensions?.errors?.map((error) => error.path)).toEqual([
      '/label',
      '/allowedNetworks',
      '/allowedNetworks',
    ]);
  });

  it('stops at the plan’s key limit, and a revoked key frees its slot', async () => {
    const account = [...store.accounts.values()][0];
    if (account) {
      account.maxKeys = 2;
    }
    const first = await service.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'one' });
    await service.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'two' });
    const third = await service.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'three' });
    expect(!third.ok && third.extensions).toMatchObject({ limit: 'keys', maximum: 2 });

    const firstId = first.ok ? first.value.key.id : 0;
    const revoked = await service.revokeKey(contextFor(), 'cust-1', firstId);
    expect(revoked.ok).toBe(true);
    const again = await service.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'three' });
    expect(again.ok).toBe(true);
  });

  it('stops at the plan’s site limit for new sites only', async () => {
    const account = [...store.accounts.values()][0];
    if (account) {
      account.maxSites = 1;
    }
    await service.mintKey(contextFor(), 'cust-1', { mode: 'website', url: 'one.example' });
    const second = await service.mintKey(contextFor(), 'cust-1', {
      mode: 'website',
      url: 'two.example',
    });
    expect(!second.ok && second.extensions).toMatchObject({ limit: 'sites', maximum: 1 });

    const sameSite = await service.mintKey(contextFor(), 'cust-1', {
      mode: 'website',
      url: 'one.example',
    });
    expect(sameSite.ok).toBe(true);
  });

  it('mints nothing while the account is on hold or suspended', async () => {
    await service.setState(contextFor(), 'cust-1', 'on-hold');
    const onHold = await service.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'x' });
    expect(!onHold.ok && onHold.problem).toBe('account-on-hold');

    await service.setState(contextFor(), 'cust-1', 'active');
    const account = [...store.accounts.values()][0];
    if (account) {
      account.isBlocked = true;
    }
    const blocked = await service.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'x' });
    expect(!blocked.ok && blocked.problem).toBe('account-blocked');
  });

  it('caps minting per day, but never revoking', async () => {
    const capped = createProvisioningService(store, { ...CAPS, maxKeysPerDay: 1 });
    const first = await capped.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'one' });
    const second = await capped.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'two' });
    expect(!second.ok && second.problem).toBe('provisioning-cap');

    const revoked = await capped.revokeKey(
      contextFor(),
      'cust-1',
      first.ok ? first.value.key.id : 0,
    );
    expect(revoked.ok).toBe(true);
  });

  it('updates a key’s label and networks, and 404s a key on another account', async () => {
    const minted = await service.mintKey(contextFor(), 'cust-1', { mode: 'custom', label: 'one' });
    const keyId = minted.ok ? minted.value.key.id : 0;

    const updated = await service.updateKey(contextFor(), 'cust-1', keyId, {
      label: 'renamed',
      allowedNetworks: ['198.51.100.4'],
    });
    expect(updated.ok && updated.value.key).toMatchObject({
      label: 'renamed',
      allowedNetworks: ['198.51.100.4/32'],
    });

    await service.putAccount(contextFor(), 'cust-2', { email: 'b@example.com', plan: 'agency' });
    const wrongAccount = await service.updateKey(contextFor(), 'cust-2', keyId, { label: 'x' });
    expect(!wrongAccount.ok && wrongAccount.problem).toBe('not-found');
  });
});

describe('key refusals', () => {
  const row = (overrides: Partial<LicenceRow> = {}): LicenceRow => ({
    licence_id: 42,
    api_key_id: 7,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 0,
    daily_call_quota: 100,
    ...overrides,
  });

  it('refuses a blocked or on-hold account, and an address outside the key’s networks', () => {
    expect(keyRefusalFor(row(), '198.51.100.9')).toBeNull();
    expect(keyRefusalFor(row({ is_blocked: 1, is_paused: 1 }), '198.51.100.9')).toBe(
      'account-blocked',
    );
    expect(keyRefusalFor(row({ is_paused: 1 }), '198.51.100.9')).toBe('account-on-hold');
    expect(keyRefusalFor(row({ allowed_networks: '203.0.113.0/24' }), '198.51.100.9')).toBe(
      'source-not-allowed',
    );
    expect(
      keyRefusalFor(row({ allowed_networks: '203.0.113.0/24,198.51.100.9/32' }), '198.51.100.9'),
    ).toBeNull();
  });

  it('answers a refused legacy key as an unknown one', async () => {
    const warnings: string[] = [];
    const request = {
      timing: startTiming(),
      licence: emptyLicence(),
      clientAddress: '198.51.100.9',
      headers: { 'x-apikey': 'K'.repeat(32) },
      body: {},
      socket: { remoteAddress: '198.51.100.9' },
      logger: { ...SILENT_LOGGER, warn: (message: string) => warnings.push(message) },
    } as never;
    const reply = { code: () => reply, send: () => reply, header: () => reply } as never;

    const result = await resolveLicence(
      { findByApiKey: () => Promise.resolve(row({ licence_id: 4242, is_paused: 1 })) },
      request,
      reply,
    );

    expect(result).toBeUndefined();
    expect((request as { licence: Licence }).licence.id).toBe(0);
    expect(warnings).toEqual(['API key refused']);
  });
});

describe('/v3/provisioning routes', () => {
  const SHOP_KEY = `ss_${'S'.repeat(40)}`;
  const PINNED_SHOP_KEY = `ss_${'P'.repeat(40)}`;
  const CUSTOMER_KEY = `ss_${'C'.repeat(40)}`;
  const ON_HOLD_KEY = `ss_${'H'.repeat(40)}`;

  const record = (scopes: string[], overrides: Partial<LicenceRow> = {}): KeyRecord => ({
    row: {
      licence_id: SHOP_ACCOUNT_ID,
      api_key_id: 9,
      language: 'en',
      is_active: 1,
      is_admin: 0,
      is_unmetered: 0,
      calls_made_today: 0,
      daily_call_quota: 0,
      ...overrides,
    },
    scopes,
    hint: 'ss_SSSS…SSSS',
    licenceTitle: 'spamshield.cloud',
  });

  const keyStore: V3KeyStore = {
    findByKeyHash: (keyHash) => {
      const records = new Map<string, KeyRecord>([
        [hashApiKey(SHOP_KEY).toString('hex'), record(['provision'])],
        [
          hashApiKey(PINNED_SHOP_KEY).toString('hex'),
          record(['provision'], { allowed_networks: '203.0.113.6/32' }),
        ],
        [hashApiKey(CUSTOMER_KEY).toString('hex'), record(['classify'], { licence_id: 1001 })],
        [
          hashApiKey(ON_HOLD_KEY).toString('hex'),
          record(['classify'], { licence_id: 1002, is_paused: 1 }),
        ],
      ]);
      return Promise.resolve(records.get(keyHash.toString('hex')));
    },
  };

  let app: FastifyInstance;
  let store: MemoryProvisioningStore;

  beforeAll(async () => {
    store = createMemoryProvisioningStore();
    app = buildApp({
      ...testAppOptions(),
      v3KeyStore: keyStore,
      siteStore: createMemorySiteStore(),
      provisioningStore: store,
      provisioningCaps: CAPS,
      clientAddress: () => '198.51.100.9',
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const call = (method: 'GET' | 'PUT' | 'POST', url: string, key: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${key}` },
      ...(payload ? { payload } : {}),
    });

  it('creates an account and mints a key for a provision key', async () => {
    const created = await call('PUT', '/v3/provisioning/accounts/cust-1', SHOP_KEY, {
      email: 'owner@example.com',
      plan: 'agency',
    });
    expect(created.statusCode).toBe(201);
    expect(created.json<Record<string, unknown>>()['timing']).toBeDefined();

    const minted = await call('POST', '/v3/provisioning/accounts/cust-1/keys', SHOP_KEY, {
      mode: 'website',
      url: 'https://example.com/',
    });
    expect(minted.statusCode).toBe(201);
    expect(minted.json<{ key: { value: string } }>().key.value).toMatch(/^ss_/);
  });

  it('lists only provisionable plans', async () => {
    const response = await call('GET', '/v3/provisioning/plans', SHOP_KEY);
    expect(
      response.json<{ plans: Array<{ name: string }> }>().plans.map((plan) => plan.name),
    ).toEqual(['freelancer', 'agency']);
  });

  it('refuses a key without the provision scope', async () => {
    const response = await call('GET', '/v3/provisioning/plans', CUSTOMER_KEY);
    expect(response.statusCode).toBe(403);
    expect(response.json<Record<string, unknown>>()['requiredScope']).toBe('provision');
  });

  it('refuses a pinned provision key from another address', async () => {
    const response = await call('GET', '/v3/provisioning/plans', PINNED_SHOP_KEY);
    expect(response.statusCode).toBe(403);
    expect(response.json<Record<string, unknown>>()['type']).toMatch(/source-not-allowed$/);
  });

  it('answers an on-hold account’s key with 403 account-on-hold', async () => {
    const response = await call('GET', '/v3/account', ON_HOLD_KEY);
    expect(response.statusCode).toBe(403);
    expect(response.json<Record<string, unknown>>()['type']).toMatch(/account-on-hold$/);
  });

  it('validates the body and the reference', async () => {
    const badState = await call('PUT', '/v3/provisioning/accounts/cust-1/state', SHOP_KEY, {
      state: 'gone',
    });
    expect(badState.statusCode).toBe(400);
    const badRef = await call('GET', '/v3/provisioning/accounts/has%20space', SHOP_KEY);
    expect(badRef.statusCode).toBe(400);
  });

  it('sends Retry-After with a provisioning cap', async () => {
    const cappedApp = buildApp({
      ...testAppOptions(),
      v3KeyStore: keyStore,
      siteStore: createMemorySiteStore(),
      provisioningStore: createMemoryProvisioningStore(),
      provisioningCaps: { ...CAPS, maxAccountsPerDay: 1 },
      clientAddress: () => '198.51.100.9',
    });
    await cappedApp.ready();
    const put = (ref: string) =>
      cappedApp.inject({
        method: 'PUT',
        url: `/v3/provisioning/accounts/${ref}`,
        headers: { authorization: `Bearer ${SHOP_KEY}` },
        payload: { email: `${ref}@example.com`, plan: 'agency' },
      });
    await put('one');
    const second = await put('two');
    await cappedApp.close();

    expect(second.statusCode).toBe(429);
    expect(second.headers['retry-after']).toBeDefined();
  });
});
