/**
 * Imported networks: every reason an import is refused, withheld ranges, and that a refused or
 * dry run never writes.
 */

import type { Knex } from 'knex';
import { countProblems, ImportRefusedError } from '../src/imports/checks.js';
import { networkProblem, parseDropFeed } from '../src/networks/drop-feed.js';
import {
  importDropNetworks,
  withholdTrusted,
  type NetworkImportOptions,
} from '../src/networks/import.js';
import { parseIpv4Range, rangesOverlap } from '../src/networks/ipv4-range.js';

const PUBLISHED_AT = new Date('2026-12-15T20:26:44Z');
const NOW = new Date('2026-12-16T05:17:00Z');

/** A feed holding these ranges, with correct metadata unless overridden. */
function feedOf(networks: readonly string[], metadata: Record<string, unknown> = {}): string {
  return [
    ...networks.map((cidr) => JSON.stringify({ cidr, sblid: 'SBL1', rir: 'arin' })),
    JSON.stringify({
      type: 'metadata',
      timestamp: PUBLISHED_AT.getTime() / 1000,
      records: networks.length,
      copyright: '(c) 2026 The Spamhaus Project SLU',
      terms: 'https://www.spamhaus.org/drop/terms/',
      ...metadata,
    }),
    '',
  ].join('\n');
}

/** Distinct public /24s from 20.0.0.0 up. */
function manyNetworks(count: number): string[] {
  return Array.from(
    { length: count },
    (_unused, index) => `20.${Math.floor(index / 256)}.${index % 256}.0/24`,
  );
}

/** The problems a feed is refused for. */
function problemsOf(text: string): readonly string[] {
  let problems: readonly string[] = [];
  try {
    parseDropFeed(text);
  } catch (error) {
    if (!(error instanceof ImportRefusedError)) {
      throw error;
    }
    problems = error.problems;
  }
  return problems;
}

describe('parseIpv4Range', () => {
  it('handles addresses above 127.255.255.255 as unsigned', () => {
    expect(parseIpv4Range('223.254.0.0/16')).toEqual({
      first: 3_757_965_312,
      last: 3_758_030_847,
      prefixLength: 16,
      isCanonical: true,
    });
  });

  it('reads a bare address as a /32, and rejects what is not IPv4', () => {
    expect(parseIpv4Range('8.8.8.8')).toMatchObject({ first: 134_744_072, last: 134_744_072 });
    for (const text of ['256.0.0.0/8', '1.2.3.0/33', '2001:db8::/32', '1.2.3/24', '']) {
      expect(parseIpv4Range(text)).toBeNull();
    }
  });

  it('finds an overlap in either direction, and none between neighbours', () => {
    const wide = parseIpv4Range('20.0.0.0/16')!;
    const narrow = parseIpv4Range('20.0.5.0/24')!;
    expect(rangesOverlap(wide, narrow)).toBe(true);
    expect(rangesOverlap(narrow, wide)).toBe(true);
    expect(rangesOverlap(narrow, parseIpv4Range('20.0.6.0/24')!)).toBe(false);
  });
});

describe('networkProblem', () => {
  it.each(['1.10.16.0/20', '223.254.0.0/16', '20.0.0.0/10', '20.0.0.1/32'])(
    'accepts %s',
    (cidr) => {
      expect(networkProblem(cidr)).toBeNull();
    },
  );

  it.each([
    ['0.0.0.0/0', 'wider than'],
    ['20.0.0.0/9', 'wider than'],
    ['20.0.0.1/24', 'standard form'],
    ['20.0.0.0', 'standard form'],
    ['020.0.0.0/24', 'standard form'],
    ['2001:db8::/32', 'not an IPv4 CIDR'],
    ['20.0.0.0/24; reboot', 'not an IPv4 CIDR'],
    ['10.1.0.0/16', 'reserved'],
    ['100.64.0.0/24', 'reserved'],
    ['127.0.0.0/24', 'reserved'],
    ['172.0.0.0/10', 'reserved'],
    ['192.168.1.0/24', 'reserved'],
    ['224.0.0.0/24', 'reserved'],
    ['255.255.255.255/32', 'reserved'],
  ])('refuses %s', (cidr, reason) => {
    expect(networkProblem(cidr)).toContain(reason);
  });
});

describe('parseDropFeed', () => {
  it('counts repeated ranges as the feed does, then stores each once', () => {
    const feed = parseDropFeed(feedOf(['20.0.0.0/24', '20.0.1.0/24', '20.0.0.0/24']));
    expect(feed.networks).toEqual(['20.0.0.0/24', '20.0.1.0/24']);
    expect(feed.publishedAt).toEqual(PUBLISHED_AT);
  });

  it('refuses a truncated feed', () => {
    const text = feedOf(['20.0.0.0/24', '20.0.1.0/24']);
    expect(problemsOf(text.split('\n').slice(0, 1).join('\n'))).toEqual([
      expect.stringContaining('no metadata record'),
    ]);
    expect(problemsOf(feedOf(['20.0.0.0/24'], { records: 2 }))).toEqual([
      expect.stringContaining('says it has 2 ranges but holds 1'),
    ]);
  });

  it('refuses an HTML page, an unknown record and incomplete metadata', () => {
    expect(problemsOf('<html>blocked</html>')[0]).toContain('is not JSON');
    expect(problemsOf(`{"asn":1}\n${feedOf(['20.0.0.0/24'])}`)[0]).toContain('neither a range');
    expect(problemsOf(feedOf(['20.0.0.0/24'], { copyright: undefined }))[0]).toContain(
      'neither a range nor complete metadata',
    );
  });

  it('names every bad range at once', () => {
    expect(problemsOf(feedOf(['10.0.0.0/16', '20.0.0.0/24', '0.0.0.0/0']))).toHaveLength(2);
  });
});

describe('countProblems', () => {
  const limits = { minimumCount: 1_000, noun: 'ranges' };

  it('allows up to a 20% change, and a first import', () => {
    expect(countProblems(1_751, null, limits)).toEqual([]);
    expect(countProblems(1_800, 1_500, limits)).toEqual([]);
    expect(countProblems(1_200, 1_500, limits)).toEqual([]);
  });

  it('refuses a small feed, and a larger change either way', () => {
    expect(countProblems(999, null, limits)).toHaveLength(1);
    expect(countProblems(1_801, 1_500, limits)).toHaveLength(1);
    expect(countProblems(1_199, 1_500, limits)).toHaveLength(1);
  });
});

describe('importDropNetworks', () => {
  /** A db that serves the reads and records whether a transaction was opened. */
  function readOnlyDb(previousCount: number | null, permanentlyAllowed: string[] = []) {
    const state = { transactions: 0 };
    const tables: Record<string, unknown> = {
      network_sources: {
        where: () => ({
          first: () =>
            Promise.resolve(previousCount === null ? undefined : { network_count: previousCount }),
        }),
      },
      ip_always_allow: {
        distinct: () => ({
          whereNull: () => Promise.resolve(permanentlyAllowed.map((address) => ({ address }))),
        }),
      },
    };
    const db = Object.assign((table: string) => tables[table], {
      transaction: () => {
        state.transactions += 1;
        return Promise.resolve();
      },
    }) as unknown as Knex;
    return { db, state };
  }

  /** Options for an import of `feed`, recording what is logged. */
  function optionsFor(feed: string, overrides: Partial<NetworkImportOptions> = {}) {
    const logged: string[] = [];
    const record = (message: string) => logged.push(message);
    const options: NetworkImportOptions = {
      dryRun: false,
      force: false,
      providerNetworks: [],
      logger: { info: record, warn: record, error: record },
      fetchFeed: () => Promise.resolve(feed),
      now: NOW,
      ...overrides,
    };
    return { options, logged };
  }

  const goodFeed = feedOf(manyNetworks(1_100));

  it('writes a good feed once', async () => {
    const { db, state } = readOnlyDb(1_100);
    const result = await importDropNetworks(db, optionsFor(goodFeed).options);
    expect(result.networks).toHaveLength(1_100);
    expect(state.transactions).toBe(1);
  });

  it('writes nothing on a dry run', async () => {
    const { db, state } = readOnlyDb(null);
    await importDropNetworks(db, optionsFor(goodFeed, { dryRun: true }).options);
    expect(state.transactions).toBe(0);
  });

  it('writes nothing when refused, or when the download fails', async () => {
    const { db, state } = readOnlyDb(2_000);
    await expect(importDropNetworks(db, optionsFor(goodFeed).options)).rejects.toThrow(
      /moved from/,
    );
    await expect(importDropNetworks(db, optionsFor('<html>').options)).rejects.toThrow(/not JSON/);
    const failing = { fetchFeed: () => Promise.reject(new Error('HTTP 410')) };
    await expect(importDropNetworks(db, optionsFor('', failing).options)).rejects.toThrow(
      'HTTP 410',
    );
    expect(state.transactions).toBe(0);
  });

  it('lets --force past the size checks only', async () => {
    const { db, state } = readOnlyDb(2_000);
    await importDropNetworks(db, optionsFor(goodFeed, { force: true }).options);
    expect(state.transactions).toBe(1);

    const reserved = feedOf([...manyNetworks(1_100), '10.0.0.0/16']);
    await expect(
      importDropNetworks(db, optionsFor(reserved, { force: true }).options),
    ).rejects.toThrow(/reserved/);
    const later = { force: true, now: new Date('2026-12-30T20:26:45Z') };
    await expect(importDropNetworks(db, optionsFor(goodFeed, later).options)).rejects.toThrow(
      /last published/,
    );
    expect(state.transactions).toBe(1);
  });

  it('withholds only the ranges a trusted provider overlaps', () => {
    const { options, logged } = optionsFor('');
    const providerNetworks = [
      { providerName: 'Inside', network: '20.0.0.9' },
      { providerName: 'Around', network: '20.1.0.0/16' },
    ];
    const result = withholdTrusted(
      ['20.0.0.0/24', '20.1.5.0/24', '20.2.0.0/24'],
      providerNetworks,
      options.logger,
    );
    expect(result).toEqual({ networks: ['20.2.0.0/24'], withheld: ['20.0.0.0/24', '20.1.5.0/24'] });
    expect(logged).toHaveLength(2);
  });

  it('warns about a permanently allowed address, and still imports its range', async () => {
    const { db } = readOnlyDb(null, ['20.0.3.7', '8.8.8.8', '2001:db8::1']);
    const { options, logged } = optionsFor(goodFeed);
    const result = await importDropNetworks(db, options);
    expect(result.networks).toContain('20.0.3.0/24');
    expect(logged.filter((message) => message.includes('always-allowed'))).toEqual([
      '20.0.3.7 is permanently always-allowed but is inside 20.0.3.0/24',
    ]);
  });
});
