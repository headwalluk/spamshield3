/** Daily event totals: which days are counted, and `GET /v3/metrics`. The SQL needs a real database. */

import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import type { RetentionDays } from '../src/db/housekeeping.js';
import {
  addDays,
  fillDays,
  firstDayToCount,
  type DailyEvents,
  type MetricsStore,
} from '../src/metrics/daily-events.js';
import type { KeyRecord, V3KeyStore } from '../src/v3/auth.js';
import { parseDayCount } from '../src/v3/routes/metrics.js';
import { testAppOptions } from './fakes/app-options.js';

const RETAIN: RetentionDays = {
  messages: 4,
  spam: 46,
  networkAbuse: 91,
  vulnProbes: 91,
  failedLogins: 46,
  hardBlocks: 101,
  apiCallLog: 90,
};

describe('addDays', () => {
  it('crosses months, years and clock changes', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
  });
});

describe('firstDayToCount', () => {
  it('starts at the oldest day no purge has touched when nothing is stored', () => {
    expect(firstDayToCount('2026-12-30', null, RETAIN)).toBe('2026-11-15');
  });

  it('counts the latest stored day again, since it may have been unfinished', () => {
    expect(firstDayToCount('2026-12-30', '2026-12-30', RETAIN)).toBe('2026-12-30');
    expect(firstDayToCount('2026-12-30', '2026-12-27', RETAIN)).toBe('2026-12-27');
  });

  it('does not go back into purged days after a long gap', () => {
    expect(firstDayToCount('2026-12-30', '2026-06-01', RETAIN)).toBe('2026-11-15');
  });
});

describe('fillDays', () => {
  it('gives every day a row, reading counts the driver returns as text', () => {
    const counted = [
      { event_date: '2026-12-29', spam: '3', failed_logins: 4, vuln_probes: 5, network_abuse: 6 },
    ] as never;
    expect(fillDays('2026-12-28', '2026-12-30', counted)).toEqual([
      { event_date: '2026-12-28', spam: 0, failed_logins: 0, vuln_probes: 0, network_abuse: 0 },
      { event_date: '2026-12-29', spam: 3, failed_logins: 4, vuln_probes: 5, network_abuse: 6 },
      { event_date: '2026-12-30', spam: 0, failed_logins: 0, vuln_probes: 0, network_abuse: 0 },
    ]);
  });
});

describe('parseDayCount', () => {
  it('defaults to 30 and accepts 1 to 400', () => {
    expect(parseDayCount(undefined)).toBe(30);
    expect(parseDayCount('1')).toBe(1);
    expect(parseDayCount('400')).toBe(400);
  });

  it.each(['0', '401', '-1', '1.5', '030', '', 'all', ['1', '2']])('refuses %j', (value) => {
    expect(parseDayCount(value)).toBeNull();
  });
});

describe('GET /v3/metrics', () => {
  const METRICS_KEY = `ss_${'M'.repeat(40)}`;
  const CLASSIFY_KEY = `ss_${'C'.repeat(40)}`;
  const OWN_METRICS_KEY = `ss_${'O'.repeat(40)}`;
  const DAYS: DailyEvents[] = [
    {
      date: '2026-12-29',
      events: { spam: 1, failedLogins: 2, vulnerabilityProbes: 3, networkAbuse: 4 },
    },
  ];

  /** A key with the given scopes, on an account with no calls left today. */
  function keyRecord(scopes: string[]): KeyRecord {
    return {
      row: {
        licence_id: 42,
        api_key_id: 7,
        language: 'en',
        is_active: 1,
        is_admin: 0,
        is_unmetered: 0,
        calls_made_today: 100,
        daily_call_quota: 100,
      },
      scopes,
      hint: null,
      licenceTitle: null,
    };
  }

  const records = new Map([
    [hashApiKey(METRICS_KEY).toString('hex'), keyRecord(['instance-metrics'])],
    [hashApiKey(CLASSIFY_KEY).toString('hex'), keyRecord(['classify'])],
    [hashApiKey(OWN_METRICS_KEY).toString('hex'), keyRecord(['metrics'])],
  ]);
  const v3KeyStore: V3KeyStore = {
    findByKeyHash: (keyHash) => Promise.resolve(records.get(keyHash.toString('hex'))),
  };
  let requestedDayCounts: number[];
  let metricsStore: MetricsStore;
  let app: FastifyInstance;

  beforeEach(async () => {
    requestedDayCounts = [];
    metricsStore = {
      listFinishedDays: (dayCount) => {
        requestedDayCounts.push(dayCount);
        return Promise.resolve(DAYS);
      },
    };
    app = buildApp({ ...testAppOptions(), v3KeyStore, siteStore: null, metricsStore });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const get = (url: string, key = METRICS_KEY) =>
    app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${key}` } });

  it('answers with the days, cacheable for an hour, without needing quota', async () => {
    const response = await get('/v3/metrics');
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, max-age=3600');
    expect(response.json()).toEqual({ timing: expect.any(Object), days: DAYS });
    expect(requestedDayCounts).toEqual([30]);
  });

  it('passes on the number of days asked for', async () => {
    await get('/v3/metrics?days=7');
    expect(requestedDayCounts).toEqual([7]);
  });

  it('refuses a number out of range, without reading anything', async () => {
    const response = await get('/v3/metrics?days=401');
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ errors: [{ path: '/days' }] });
    expect(requestedDayCounts).toEqual([]);
  });

  it.each([
    ['classify', CLASSIFY_KEY],
    ['metrics', OWN_METRICS_KEY],
  ])('refuses a key with only the %s scope', async (unusedScope, key) => {
    const response = await get('/v3/metrics', key);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ requiredScope: 'instance-metrics' });
    expect(requestedDayCounts).toEqual([]);
  });

  it('refuses a request with no key', async () => {
    const response = await app.inject({ method: 'GET', url: '/v3/metrics' });
    expect(response.statusCode).toBe(401);
  });
});
