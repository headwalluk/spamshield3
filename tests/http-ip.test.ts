/**
 * The legacy IP and lookup routes, including behaviour kept from Spam Shield 2 that looks wrong: uneven
 * metering, and a bulk lookup of invalid addresses answering 200.
 */

import type { FastifyInstance } from 'fastify';
import { InvalidIpRequestError } from '../src/reputation/errors.js';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import type { LicenceRow, LicenceStore } from '../src/http/licence.js';
import type { CallMeter } from '../src/http/metering.js';
import { ServiceRegistry } from '../src/http/metering.js';
import type { IpEventLogger } from '../src/reputation/events.js';
import type { AllowListManager, AllowListEntry } from '../src/reputation/allow-list.js';
import type { ReputationEngine } from '../src/reputation/engine.js';
import type { IpReputation } from '../src/reputation/types.js';
import type { ResetAuditEntry } from '../src/http/routes/ip.js';
import { createClassifierRegistry } from '../src/scoring/message-checker.js';
import { emptyLookups } from './fixtures/empty-lookups.js';
import { createMemorySiteStore } from './fakes/site-store.js';
import type { LookupRegistry } from '../src/lookups/index.js';

const USER_KEY = 'U'.repeat(32);
const ADMIN_KEY = 'A'.repeat(32);

function licenceRow(overrides: Partial<LicenceRow> = {}): LicenceRow {
  return {
    licence_id: 42,
    api_key_id: 7,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 1,
    daily_call_quota: 10000,
    ...overrides,
  };
}

function reputationFor(overrides: Partial<IpReputation> = {}): IpReputation {
  return {
    ipAddress: '203.0.113.7',
    country: 'GB',
    country3: 'GBR',
    countryName: 'United Kingdom',
    continent: 'EU',
    continentName: 'Europe',
    city: null,
    geoSource: 'MaxMind',
    asn: null,
    asnOrg: null,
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

interface Harness {
  app: FastifyInstance;
  metered: string[];
  events: Array<{ ip: string; event: string }>;
  audits: ResetAuditEntry[];
  deleted: string[];
  allowListAdds: Array<{ licenceId: number; ip: string; group: string | null | undefined }>;
}

/**
 * A knex stand-in covering the two raw uses in these routes: the reset delete
 * and the bad-countries query. Narrow on purpose — anything else should fail
 * loudly rather than silently return undefined.
 */
function fakeDb(deleted: string[]): unknown {
  const builder = (table: string) => ({
    where: (_column: string, value: string) => ({
      delete: () => {
        if (table === 'ip_log') {
          deleted.push(value);
        }
        return Promise.resolve(1);
      },
    }),
  });
  return Object.assign(builder, {
    raw: () => Promise.resolve([[]]),
  });
}

function buildHarness(options: { admin?: boolean; quotaExhausted?: boolean } = {}): Harness {
  const metered: string[] = [];
  const events: Array<{ ip: string; event: string }> = [];
  const audits: ResetAuditEntry[] = [];
  const deleted: string[] = [];
  const allowListAdds: Harness['allowListAdds'] = [];

  const licenceStore: LicenceStore = {
    findByApiKey: (key) => {
      if (key === ADMIN_KEY) {
        return Promise.resolve(licenceRow({ is_admin: 1 }));
      }
      if (key === USER_KEY) {
        return Promise.resolve(
          licenceRow(
            options.quotaExhausted ? { calls_made_today: 100, daily_call_quota: 100 } : {},
          ),
        );
      }
      return Promise.resolve(undefined);
    },
  };

  const meter: CallMeter = {
    record: (_licence, callTypeName) => {
      metered.push(callTypeName);
      return Promise.resolve();
    },
  };

  const reputation: ReputationEngine = {
    getIpAddressReputation: (ipAddress: string) => {
      // The real engine rejects an unparseable address rather than returning a
      // placeholder, and the route turns that into a 400.
      if (ipAddress === '192.0.2.99') {
        return Promise.reject(new Error('select * from ip_log - driver text'));
      }
      if (ipAddress === 'not-an-ip' || !ipAddress) {
        return Promise.reject(new InvalidIpRequestError('Invalid IP address'));
      }
      return Promise.resolve(reputationFor({ ipAddress }));
    },
  };

  const eventLogger: IpEventLogger = {
    logIpEvent: (ipAddress: string, eventName: string) => {
      events.push({ ip: ipAddress, event: eventName });
      return Promise.resolve();
    },
  };

  const allowList: AllowListManager = {
    addToAllowList: (licenceId, ipAddress, groupName) => {
      if (ipAddress === 'bad') {
        return Promise.reject(new InvalidIpRequestError('Invalid IP address'));
      }
      allowListAdds.push({ licenceId, ip: ipAddress, group: groupName });
      return Promise.resolve();
    },
    getAllowList: () => Promise.resolve([] as AllowListEntry[]),
    resetIpEvents: () => Promise.resolve(),
  };

  const lookups = emptyLookups();
  const classifiers = createClassifierRegistry(lookups, {
    senderIpReputation: { slug: 'sender-ip-reputation', scan: () => undefined },
  });

  const app = buildApp({
    ...testAppOptions(),
    licenceStore,
    siteStore: createMemorySiteStore(),
    database: fakeDb(deleted) as never,
    registry: { lookups, reloadables: [] } as unknown as LookupRegistry,
    reputationRoutes: {
      reputation,
      eventLogger,
      allowList,
      meter,
      auditReset: (entry) => audits.push(entry),
    },
    lookupRoutes: {
      classifiers,
      services: new ServiceRegistry(fakeDb(deleted) as never),
      apiName: 'spamshield3',
      apiVersion: '0.1.1',
    },
  });

  return { app, metered, events, audits, deleted, allowListAdds };
}

async function request(
  app: FastifyInstance,
  method: 'GET' | 'POST',
  url: string,
  key?: string,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: {
      ...(key ? { 'x-apikey': key } : {}),
      'x-caller': 'example.com',
    },
    ...(body === undefined ? {} : { payload: body as object }),
  });
}

describe('reset — the two ss3 decisions', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('rejects a selective reset with 400 instead of ss2 200-and-nothing', async () => {
    // ss2 answered 200 and deleted nothing.
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7/reset', ADMIN_KEY, {
      event: 'spam',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatch(/only event 'all' is honoured/);
    expect(harness.audits).toHaveLength(0);
  });

  it('deletes the rows and records an audit entry for reset all', async () => {
    // A reset clears the address for every account and can't be undone, so it has to be logged.
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7/reset', ADMIN_KEY, {
      event: 'all',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().message).toBe('OK');
    expect(harness.deleted).toEqual(['203.0.113.7']);
    expect(harness.audits).toHaveLength(1);
    expect(harness.audits[0]).toMatchObject({
      ipAddress: '203.0.113.7',
      licenceId: 42,
      clientHostName: 'example.com',
      rowsDeleted: 1,
    });
  });

  it('audits who asked, so a global reset is attributable', async () => {
    await request(harness.app, 'POST', '/ip/198.51.100.4/reset', ADMIN_KEY, { event: 'all' });

    const audit = harness.audits[0];
    expect(audit?.licenceId).toBe(42);
    expect(audit?.at).toBeInstanceOf(Date);
  });

  it('is admin-only — a valid non-admin licence is refused', async () => {
    // ss2 declares `failIfNotAdmin` above the route.
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7/reset', USER_KEY, {
      event: 'all',
    });

    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('Not authorised.');
    expect(harness.audits).toHaveLength(0);
    expect(harness.deleted).toHaveLength(0);
  });

  it('rejects an invalid address before anything else', async () => {
    const response = await request(harness.app, 'POST', '/ip/nope/reset', ADMIN_KEY, {
      event: 'all',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('Invalid IP address');
  });

  it('requires the event property', async () => {
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7/reset', ADMIN_KEY, {});

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('Property not specified: event');
  });

  it('rejects an unknown event type with ss2 wording', async () => {
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7/reset', ADMIN_KEY, {
      event: 'nonsense',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('Invalid event: nonsense');
  });
});

describe('POST /ip/:ipAddress — event logging', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('logs a valid event and answers the literal OK the plugin checks for', async () => {
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7', USER_KEY, {
      event: 'spam',
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().message).toBe('OK');
    expect(harness.events).toEqual([{ ip: '203.0.113.7', event: 'spam' }]);
  });

  it('rejects always-allow, though it IS in the valid event list', async () => {
    // Logging one would add an all-zero `ip_log` row, which clears a bad
    // network's `isHardBlocked`.
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7', USER_KEY, {
      event: 'always-allow',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('Always allow **NOT YET IMPLEMENTED**');
    expect(harness.events).toHaveLength(0);
  });

  it('lists the valid values when the event is unknown', async () => {
    const response = await request(harness.app, 'POST', '/ip/203.0.113.7', USER_KEY, {
      event: 'nope',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe(
      'Invalid event. Valid values: spam|failed-login|vuln-probe|abuse|hard-block|always-allow',
    );
  });

  it('does NOT consume quota, though it sits behind the quota gate', async () => {
    // ⚠ ss2's uneven metering, reproduced. Only `GET /ip/:ip` and `POST /message`
    // record a call; this one is gated by the quota without consuming it.
    await request(harness.app, 'POST', '/ip/203.0.113.7', USER_KEY, { event: 'spam' });

    expect(harness.metered).toHaveLength(0);
  });
});

describe('GET /ip/:ipAddress — reputation lookup', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('returns the reputation under the ipReputation key', async () => {
    const response = await request(harness.app, 'GET', '/ip/203.0.113.7', USER_KEY);

    expect(response.statusCode).toBe(200);
    expect(response.json().ipReputation).toMatchObject({ ipAddress: '203.0.113.7' });
  });

  it('IS metered — one of only two routes that consume quota', async () => {
    await request(harness.app, 'GET', '/ip/203.0.113.7', USER_KEY);

    expect(harness.metered).toEqual(['ip-reputation']);
  });

  it('answers 400, not 500, for an unparseable address', async () => {
    const response = await request(harness.app, 'GET', '/ip/not-an-ip', USER_KEY);

    expect(response.statusCode).toBe(400);
  });

  it('does not pass on the text of an unexpected error', async () => {
    for (const response of [
      await request(harness.app, 'GET', '/ip/192.0.2.99', USER_KEY),
      await request(harness.app, 'POST', '/ips', USER_KEY, { ips: ['192.0.2.99'] }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('Internal error');
    }
  });

  it('401s when the quota is exhausted', async () => {
    const exhausted = buildHarness({ quotaExhausted: true });
    await exhausted.app.ready();

    const response = await request(exhausted.app, 'GET', '/ip/203.0.113.7', USER_KEY);

    expect(response.statusCode).toBe(401);
    expect(exhausted.metered).toHaveLength(0);
    await exhausted.app.close();
  });
});

describe('POST /ips — bulk reputation', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('rejects a non-array ips property', async () => {
    const response = await request(harness.app, 'POST', '/ips', USER_KEY, { ips: 'nope' });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('Invalid request');
  });

  it('silently drops invalid and duplicate addresses', async () => {
    // ⚠ Not reported — the response simply has fewer entries than the request.
    const response = await request(harness.app, 'POST', '/ips', USER_KEY, {
      ips: ['203.0.113.7', 'garbage', '203.0.113.7', '198.51.100.4'],
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().ipReputations).toHaveLength(2);
  });

  it('returns 200 with an empty array when nothing is valid', async () => {
    // ⚠ ss2 has the error branch written and commented out; the empty list wins.
    const response = await request(harness.app, 'POST', '/ips', USER_KEY, { ips: ['garbage'] });

    expect(response.statusCode).toBe(200);
    expect(response.json().ipReputations).toEqual([]);
  });

  it('does NOT consume quota', async () => {
    await request(harness.app, 'POST', '/ips', USER_KEY, { ips: ['203.0.113.7'] });

    expect(harness.metered).toHaveLength(0);
  });
});

describe('always-allow list', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('is Tier 2 — reachable with an exhausted quota', async () => {
    // ⚠ Deliberate: managing an allow list is account administration, so running
    // out of calls must not lock a customer out of it.
    const exhausted = buildHarness({ quotaExhausted: true });
    await exhausted.app.ready();

    const response = await request(exhausted.app, 'GET', '/ip/allow', USER_KEY);

    expect(response.statusCode).toBe(200);
    await exhausted.app.close();
  });

  it('falls back to the caller host as the group name', async () => {
    await request(harness.app, 'POST', '/ip/allow', USER_KEY, { ip: '203.0.113.7' });

    expect(harness.allowListAdds[0]).toMatchObject({ ip: '203.0.113.7', group: 'example.com' });
  });

  it('prefers an explicit group name from the path', async () => {
    await request(harness.app, 'POST', '/ip/allow/My%20Group', USER_KEY, { ip: '203.0.113.7' });

    // ⚠ The sanitiser does not collapse runs, so a space becomes one hyphen but
    // consecutive specials each get their own.
    expect(harness.allowListAdds[0]?.group).toBe('my-group');
  });

  it('sends a null payload with the text in messages', async () => {
    // ⚠ ss2's odd but recorded shape: `sendData(req, res, null, null, message)`.
    const response = await request(harness.app, 'POST', '/ip/allow', USER_KEY, {
      ip: '203.0.113.7',
    });

    const body = response.json();
    expect(body.response).toBeNull();
    expect(body.messages).toEqual(['Added 203.0.113.7 to the always-allow list']);
  });
});

describe('status and lookup routes', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('serves GET /status without any API key', async () => {
    // ⚠ Tier 1. A client probing the API before authenticating must get an
    // answer, so this must not require a key.
    const response = await request(harness.app, 'GET', '/status');

    expect(response.statusCode).toBe(200);
    expect(response.json().status).toMatchObject({ name: 'spamshield3', version: '0.1.1' });
  });

  it('hides adminInfo from a non-admin caller', async () => {
    const anonymous = (await request(harness.app, 'GET', '/status')).json();
    const admin = (await request(harness.app, 'GET', '/status', ADMIN_KEY)).json();

    expect(anonymous.status.adminInfo).toBeUndefined();
    expect(admin.status.adminInfo).toBeDefined();
  });

  it('serves GET /message without a key, keyed by slug', async () => {
    const response = await request(harness.app, 'GET', '/message');

    expect(response.statusCode).toBe(200);
    const classifiers = response.json().status.classifiers;
    expect(Object.keys(classifiers)).toHaveLength(11);
    expect(classifiers['sanity-checker']).toMatchObject({ name: 'Sanity checker', tier: 1 });
  });

  it('serves GET /message/classifier as an array with a name on each', async () => {
    // The plugin requires each entry to carry a `name`.
    const response = await request(harness.app, 'GET', '/message/classifier', USER_KEY);

    const classifiers = response.json().classifier;
    expect(Array.isArray(classifiers)).toBe(true);
    expect(classifiers).toHaveLength(11);
    for (const entry of classifiers) {
      expect(typeof entry.name).toBe('string');
    }
  });

  it('never serialises a classifier callback', async () => {
    // ss2 sends its registration array as-is and relies on JSON dropping the
    // function. ss3 sends the metadata explicitly; this proves the result.
    const response = await request(harness.app, 'GET', '/message/classifier', USER_KEY);

    for (const entry of response.json().classifier) {
      expect(entry).not.toHaveProperty('callback');
      expect(entry).not.toHaveProperty('classifier');
    }
  });

  it('returns the six account properties ss2 exposes', async () => {
    const response = await request(harness.app, 'GET', '/account', USER_KEY);

    expect(Object.keys(response.json().account)).toEqual([
      'callsMadeToday',
      'callsRemaining',
      'dailyQuota',
      'isActive',
      'isUnmetered',
      'language',
    ]);
  });

  it('401s /account without a key', async () => {
    const response = await request(harness.app, 'GET', '/account');

    expect(response.statusCode).toBe(401);
  });
});

describe('GET /bad-networks', () => {
  it('lists the networks, then the sources to credit, for an admin only', async () => {
    const harness = buildHarness();
    const response = await request(harness.app, 'GET', '/bad-networks', ADMIN_KEY);

    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json()).slice(-2)).toEqual(['badNetworks', 'networkSources']);
    expect((await request(harness.app, 'GET', '/bad-networks', USER_KEY)).statusCode).toBe(401);
  });
});
