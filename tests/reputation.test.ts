/**
 * Reputation arithmetic. The expected numbers came from running Spam Shield 2 on the same addresses.
 *
 * ⚠ No real GeoIP answers: the files are updated often.
 */

import { calculateReputation, roundReputation } from '../src/reputation/calculator.js';
import { createIpEventLogger } from '../src/reputation/events.js';
import {
  createAllowListManager,
  sanitiseGroupName,
  toServerDateTimeString,
} from '../src/reputation/allow-list.js';
import { ipReputation } from '../src/scoring/config.js';
import type { GeoData, IpEventCounters, ReputationInputs } from '../src/reputation/types.js';

const STUB_GEO: GeoData = {
  ipAddress: '203.0.113.7',
  continent: null,
  continentName: null,
  country: '??',
  country3: null,
  countryName: 'Unknown',
  city: null,
  timeZone: null,
  latitude: 0,
  longitude: 0,
  source: null,
};

function counters(overrides: Partial<IpEventCounters> = {}): IpEventCounters {
  return {
    spams: 0,
    failedLogins: 0,
    networkAbuses: 0,
    vulnProbes: 0,
    hardBlocks: 0,
    ...overrides,
  };
}

function inputsFor(overrides: Partial<ReputationInputs> = {}): ReputationInputs {
  return {
    ipAddress: '203.0.113.7',
    counters: counters(),
    isOnAlwaysAllowList: false,
    geo: STUB_GEO,
    asn: { asn: null, asnOrg: null },
    isDataCenter: false,
    badNetwork: null,
    trustedProvider: null,
    ...overrides,
  };
}

describe('roundReputation', () => {
  it('rounds to two decimal places, not the message score’s three', () => {
    expect(roundReputation(0.847)).toBe(0.85);
    expect(roundReputation(0.844)).toBe(0.84);
  });
});

describe('calculateReputation — a clean address', () => {
  it('scores the base score when ip_log holds no row', () => {
    const result = calculateReputation(inputsFor({ counters: null }));
    expect(result.score.value).toBe(ipReputation.baseScore);
    expect(result.score.description).toBe('Neutral');
    expect(result.score.isOk).toBe(true);
    expect(result.isSpammer).toBe(false);
  });

  it('treats an all-zero counter row the same as no row', () => {
    // ⚠ Different branches in ss2 — `rows.length == 0` versus a row of zeros —
    // but they must land identically.
    const withRow = calculateReputation(inputsFor({ counters: counters() }));
    const withoutRow = calculateReputation(inputsFor({ counters: null }));
    expect(withRow).toEqual(withoutRow);
  });
});

describe('calculateReputation — thresholds', () => {
  it.each([
    [2, false],
    [3, true],
    [4, true],
  ])('flags isSpammer at %i spams → %s', (spams, expected) => {
    expect(calculateReputation(inputsFor({ counters: counters({ spams }) })).isSpammer).toBe(
      expected,
    );
  });

  it.each([
    [6, false],
    [7, true],
  ])('flags isHeavySpammer at %i spams → %s', (spams, expected) => {
    expect(calculateReputation(inputsFor({ counters: counters({ spams }) })).isHeavySpammer).toBe(
      expected,
    );
  });

  it.each([
    [3, false],
    [4, true],
  ])('flags isLoginBruteForcer at %i failed logins → %s', (failedLogins, expected) => {
    expect(
      calculateReputation(inputsFor({ counters: counters({ failedLogins }) })).isLoginBruteForcer,
    ).toBe(expected);
  });

  it('flags isNetworkAbuser and isVulnProber from one event each', () => {
    expect(
      calculateReputation(inputsFor({ counters: counters({ networkAbuses: 1 }) })).isNetworkAbuser,
    ).toBe(true);
    expect(
      calculateReputation(inputsFor({ counters: counters({ vulnProbes: 1 }) })).isVulnProber,
    ).toBe(true);
  });

  it('flags isHardBlocked from a single hard block', () => {
    const result = calculateReputation(inputsFor({ counters: counters({ hardBlocks: 1 }) }));
    expect(result.isHardBlocked).toBe(true);
    // One hard block weighs 1.0, which floors the score from 0.95.
    expect(result.score.value).toBe(0);
    expect(result.score.description).toBe('The worst');
    expect(result.score.isOk).toBe(false);
  });
});

describe('calculateReputation — weights and the band ladder', () => {
  it.each([
    [{ spams: 1 }, 0.84],
    [{ failedLogins: 1 }, 0.83],
    [{ networkAbuses: 1 }, 0.82],
    [{ vulnProbes: 1 }, 0.81],
  ])('subtracts the per-event weight for %p → %d', (overrides, expected) => {
    expect(calculateReputation(inputsFor({ counters: counters(overrides) })).score.value).toBe(
      expected,
    );
  });

  it.each([
    [0, 'Neutral', true],
    [1, 'Neutral', true],
    [2, 'Sub-par', true],
    [3, 'Suspicious', true],
    [6, 'Very poor', false],
    [8, 'The worst', false],
  ])('lands %i spams in the %s band', (spams, description, isOk) => {
    const result = calculateReputation(inputsFor({ counters: counters({ spams }) }));
    expect(result.score.description).toBe(description);
    expect(result.score.isOk).toBe(isOk);
  });

  it('clamps at zero rather than going negative', () => {
    const result = calculateReputation(inputsFor({ counters: counters({ spams: 100 }) }));
    expect(result.score.value).toBe(0);
  });
});

describe('calculateReputation — trusted sources', () => {
  it('reports the always-allow list and ignores the events entirely', () => {
    const result = calculateReputation(
      inputsFor({ isOnAlwaysAllowList: true, counters: counters({ spams: 50, hardBlocks: 9 }) }),
    );
    expect(result.trustedSource).toBe('Always allow list');
    expect(result.isAlwaysAllowed).toBe(true);
    expect(result.score.value).toBe(1.0);
    expect(result.score.description).toBe('Trusted');
    // ⚠ The flags stay false: a trusted address never has its counters read.
    expect(result.isSpammer).toBe(false);
    expect(result.isHardBlocked).toBe(false);
  });

  it('reports a trusted provider the same way', () => {
    const result = calculateReputation(inputsFor({ trustedProvider: 'Googlebot' }));
    expect(result.trustedSource).toBe('Googlebot');
    expect(result.isAlwaysAllowed).toBe(true);
    expect(result.score.value).toBe(1.0);
  });
});

describe('calculateReputation — bad networks', () => {
  it('floors the score and hard-blocks when there is no ip_log row', () => {
    const result = calculateReputation(inputsFor({ badNetwork: '203.0.113.0/24', counters: null }));
    expect(result.isBadNetwork).toBe(true);
    expect(result.isHardBlocked).toBe(true);
    expect(result.score.value).toBe(0);
    expect(result.score.description).toBe('Bad network');
  });

  it('⚠ has its isHardBlocked overwritten when an ip_log row exists', () => {
    // ss2 sets `isHardBlocked` from the counters after the bad-network check, so any `ip_log` row clears it.
    // The score stays 0.
    const result = calculateReputation(
      inputsFor({ badNetwork: '203.0.113.0/24', counters: counters() }),
    );
    expect(result.isBadNetwork).toBe(true);
    expect(result.isHardBlocked).toBe(false);
    expect(result.score.value).toBe(0);
    expect(result.score.description).toBe('Bad network');
  });

  it('reports isOk false for a bad network (ss2 reported true)', () => {
    expect(calculateReputation(inputsFor({ badNetwork: '203.0.113.0/24' })).score.isOk).toBe(false);
  });

  it('⚠ lets a trusted provider beat a bad network', () => {
    // Step 6 overwrites step 3: the trusted branch runs last and wins.
    const result = calculateReputation(
      inputsFor({ badNetwork: '203.0.113.0/24', trustedProvider: 'Googlebot' }),
    );
    expect(result.score.value).toBe(1.0);
    expect(result.score.description).toBe('Trusted');
    expect(result.score.isOk).toBe(true);
    // ...while the bad-network flags remain set.
    expect(result.isBadNetwork).toBe(true);
    expect(result.isHardBlocked).toBe(true);
  });
});

describe('calculateReputation — enrichment passthrough', () => {
  it('copies the geo and ASN fields onto the result', () => {
    const result = calculateReputation(
      inputsFor({
        geo: { ...STUB_GEO, country: 'GB', country3: 'GBR', countryName: 'United Kingdom' },
        asn: { asn: 12345, asnOrg: 'Example Hosting' },
        isDataCenter: true,
      }),
    );
    expect(result).toMatchObject({
      country: 'GB',
      country3: 'GBR',
      countryName: 'United Kingdom',
      asn: 12345,
      asnOrg: 'Example Hosting',
      isDataCenter: true,
    });
  });

  it('always reports isCountryTainted false — ss2 never assigns it', () => {
    // ⚠ Initialised and never written in `getIpAddressReputation`. Pinned so the
    // dead field is not mistaken for a live one.
    expect(calculateReputation(inputsFor()).isCountryTainted).toBe(false);
  });
});

describe('logIpEvent', () => {
  /** A knex stand-in that captures the row instead of inserting it. */
  function captureLogger(country = 'GB'): {
    logger: ReturnType<typeof createIpEventLogger>;
    rows: Record<string, unknown>[];
  } {
    const rows: Record<string, unknown>[] = [];
    const db = ((table: string) => ({
      insert: async (row: Record<string, unknown>): Promise<void> => {
        expect(table).toBe('ip_log');
        rows.push(row);
        await Promise.resolve();
      },
    })) as unknown as Parameters<typeof createIpEventLogger>[0]['db'];

    const geoip = {
      getGeoData: () => ({ ...STUB_GEO, country }),
      getAsnData: () => ({ asn: null, asnOrg: null }),
    };

    return { logger: createIpEventLogger({ db, geoip }), rows };
  }

  it.each([
    ['spam', 'is_spam'],
    ['failed-login', 'is_failed_login'],
    ['vuln-probe', 'is_vuln_probe'],
    ['abuse', 'is_abuse'],
    ['hard-block', 'is_hard_block'],
  ])('expands %s into exactly the %s column', async (eventName, column) => {
    const { logger, rows } = captureLogger();
    await logger.logIpEvent('203.0.113.7', eventName);

    const flags = ['is_spam', 'is_failed_login', 'is_vuln_probe', 'is_abuse', 'is_hard_block'];
    for (const flag of flags) {
      expect(rows[0]![flag]).toBe(flag === column);
    }
  });

  it('⚠ writes an all-zero row for always-allow', async () => {
    // `always-allow` has no flag, so logging it adds an all-zero row, which clears a bad network's
    // `isHardBlocked`.
    const { logger, rows } = captureLogger();
    await logger.logIpEvent('203.0.113.7', 'always-allow');
    for (const flag of [
      'is_spam',
      'is_failed_login',
      'is_vuln_probe',
      'is_abuse',
      'is_hard_block',
    ]) {
      expect(rows[0]![flag]).toBe(false);
    }
  });

  it('records the country and the calling hostname', async () => {
    const { logger, rows } = captureLogger('DE');
    await logger.logIpEvent('203.0.113.7', 'spam', { clientHostName: 'example.co.uk' });
    expect(rows[0]).toMatchObject({
      address: '203.0.113.7',
      country: 'DE',
      caller: 'example.co.uk',
    });
  });

  it('records a null caller when no licence is supplied', async () => {
    const { logger, rows } = captureLogger();
    await logger.logIpEvent('203.0.113.7', 'spam');
    expect(rows[0]!['caller']).toBeNull();
  });

  it('omits event_date, which the database generates', async () => {
    const { logger, rows } = captureLogger();
    await logger.logIpEvent('203.0.113.7', 'spam');
    expect(rows[0]).not.toHaveProperty('event_date');
    expect(rows[0]).not.toHaveProperty('event_time');
  });

  it('rejects an invalid address without writing', async () => {
    const { logger, rows } = captureLogger();
    await expect(logger.logIpEvent('not-an-ip', 'spam')).rejects.toThrow(/Invalid IP address/);
    expect(rows).toHaveLength(0);
  });

  it('rejects an unknown event name without writing', async () => {
    const { logger, rows } = captureLogger();
    await expect(logger.logIpEvent('203.0.113.7', 'nonsense')).rejects.toThrow(/Unhandled event/);
    expect(rows).toHaveLength(0);
  });
});

describe('sanitiseGroupName', () => {
  it.each([
    ['general', 'general'],
    ['My Group', 'my-group'],
    // Each non-[a-z0-9] character yields its own hyphen — they are not collapsed.
    // 'My Group!! 2' is space + ! + ! + space, so THREE hyphens before the 2.
    ['My Group!! 2', 'my-group---2'],
    ['UPPER', 'upper'],
    ['a_b.c', 'a-b-c'],
  ])('sanitises %s → %s', (input, expected) => {
    expect(sanitiseGroupName(input)).toBe(expected);
  });

  it.each([[null], [undefined], ['']])('returns null for %p', (input) => {
    // ⚠ Null, not 'general'. The default lives at the call site, and the two
    // callers treat null differently: add falls back to 'general', while the
    // list query treats it as "no group filter".
    expect(sanitiseGroupName(input as string | null | undefined)).toBeNull();
  });
});

describe('toServerDateTimeString', () => {
  it('renders without milliseconds or a zone suffix', () => {
    expect(toServerDateTimeString(new Date('2026-08-04T12:34:56.789Z'))).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/,
    );
  });

  it('shifts by the local UTC offset, as ss2 does', () => {
    // ⚠ Looks like a bug and must not be "fixed" here: the value goes straight
    // into a zone-less DATETIME column that is compared against the server
    // clock, so changing the shift would move every allow-list expiry.
    const instant = new Date('2026-08-04T12:34:56.000Z');
    const expected = new Date(instant.getTime() - instant.getTimezoneOffset() * 60000)
      .toISOString()
      .split('.')[0];
    expect(toServerDateTimeString(instant)).toBe(expected);
  });
});

describe('resetIpEvents', () => {
  function captureManager(): {
    manager: ReturnType<typeof createAllowListManager>;
    deletes: string[];
  } {
    const deletes: string[] = [];
    const db = ((table: string) => ({
      where: (criteria: Record<string, unknown>) => ({
        delete: async (): Promise<void> => {
          deletes.push(`${table}:${JSON.stringify(criteria)}`);
          await Promise.resolve();
        },
      }),
    })) as unknown as Parameters<typeof createAllowListManager>[0]['db'];

    return {
      manager: createAllowListManager({
        db,
        reputation: { getIpAddressReputation: () => Promise.reject(new Error('unused')) },
      }),
      deletes,
    };
  }

  it("deletes every event for 'all'", async () => {
    const { manager, deletes } = captureManager();
    await manager.resetIpEvents('203.0.113.7', 'all');
    expect(deletes).toEqual(['ip_log:{"address":"203.0.113.7"}']);
  });

  it('⚠ is a silent no-op for a specific event type', async () => {
    // ss2's per-event DELETE is commented out and the route falls through to
    // sendOk, so a caller resetting just 'spam' gets a 200 and nothing happens.
    // Preserved because it is observable API behaviour — but it is a live defect
    // and is flagged for a post-parity decision.
    const { manager, deletes } = captureManager();
    await expect(manager.resetIpEvents('203.0.113.7', 'spam')).resolves.toBeUndefined();
    expect(deletes).toEqual([]);
  });

  it('rejects an unknown event name', async () => {
    const { manager, deletes } = captureManager();
    await expect(manager.resetIpEvents('203.0.113.7', 'nonsense')).rejects.toThrow(/Invalid event/);
    expect(deletes).toEqual([]);
  });

  it('rejects an invalid address before touching the database', async () => {
    const { manager, deletes } = captureManager();
    await expect(manager.resetIpEvents('not-an-ip', 'all')).rejects.toThrow(/Invalid IP address/);
    expect(deletes).toEqual([]);
  });
});
