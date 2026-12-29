/**
 * Imported datacenter ASNs: which ones are picked from the feed, every reason an import is refused,
 * and that a refused or dry run never writes.
 */

import type { Knex } from 'knex';
import { importDatacenterAsns, type AsnImportOptions } from '../src/asns/import.js';
import { parseIpverseFeed } from '../src/asns/ipverse-feed.js';

const NOW = new Date('2026-12-18T04:00:00Z');
const NEWEST_ANNOUNCEMENT = '2026-12-17';

/** One feed record, a datacenter unless overridden. */
function recordOf(asn: number, metadata: Record<string, unknown> = {}) {
  return {
    asn,
    metadata: {
      description: `Host ${asn}`,
      category: 'hosting',
      networkRole: 'stub',
      ...metadata,
    },
    lastAnnounced: NEWEST_ANNOUNCEMENT,
  };
}

/** A feed of this many datacenter ASNs. */
function feedOf(count: number): string {
  return JSON.stringify(Array.from({ length: count }, (_unused, index) => recordOf(index + 1)));
}

describe('parseIpverseFeed', () => {
  it('keeps hosting networks at the edge, and not ISPs or transit networks', () => {
    const feed = parseIpverseFeed(
      JSON.stringify([
        recordOf(199457, { description: 'SolidCore Hosting LTD' }),
        recordOf(62468, { networkRole: 'access_provider', description: null }),
        recordOf(25180, { networkRole: 'midsize_transit' }),
        recordOf(199468, { networkRole: 'content_network' }),
        recordOf(2856, { category: 'isp' }),
        recordOf(64512, { category: null, networkRole: null }),
      ]),
    );

    expect(feed.asns).toEqual([
      { asn: 199457, name: 'SolidCore Hosting LTD' },
      { asn: 62468, name: '' },
    ]);
  });

  it('reports the newest announcement, ignoring networks never announced', () => {
    const feed = parseIpverseFeed(
      JSON.stringify([
        { ...recordOf(1), lastAnnounced: '2026-11-30' },
        { ...recordOf(2), lastAnnounced: '2026-12-02' },
        { ...recordOf(3), lastAnnounced: null },
      ]),
    );

    expect(feed.newestAnnouncement).toBe('2026-12-02');
  });

  it.each([
    ['<html>', /not JSON/],
    ['{}', /not a JSON array/],
    ['[null]', /record 1 has no ASN/],
    ['[{"asn":1}]', /record 1 has no ASN or no metadata/],
  ])('refuses %s', (text, message) => {
    expect(() => parseIpverseFeed(text)).toThrow(message);
  });
});

describe('importDatacenterAsns', () => {
  /** A db that serves the previous count and records whether a transaction was opened. */
  function readOnlyDb(previousCount: number | null) {
    const state = { transactions: 0 };
    const previous = previousCount === null ? undefined : { asn_count: previousCount };
    const db = Object.assign(
      () => ({ where: () => ({ first: () => Promise.resolve(previous) }) }),
      {
        transaction: () => {
          state.transactions += 1;
          return Promise.resolve();
        },
      },
    ) as unknown as Knex;
    return { db, state };
  }

  /** Options for an import of `feed`. */
  function optionsFor(feed: string, overrides: Partial<AsnImportOptions> = {}): AsnImportOptions {
    return {
      dryRun: false,
      force: false,
      logger: { info: () => {} },
      fetchFeed: () => Promise.resolve(feed),
      now: NOW,
      ...overrides,
    };
  }

  const goodFeed = feedOf(6_000);

  it('writes a good feed once, and nothing on a dry run', async () => {
    const { db, state } = readOnlyDb(6_000);
    await importDatacenterAsns(db, optionsFor(goodFeed, { dryRun: true }));
    expect(state.transactions).toBe(0);
    await expect(importDatacenterAsns(db, optionsFor(goodFeed))).resolves.toHaveLength(6_000);
    expect(state.transactions).toBe(1);
  });

  it('writes nothing when the size is wrong, unless forced', async () => {
    const { db, state } = readOnlyDb(9_000);
    await expect(importDatacenterAsns(db, optionsFor(goodFeed))).rejects.toThrow(/moved from/);
    await expect(importDatacenterAsns(db, optionsFor(feedOf(10)))).rejects.toThrow(/only 10/);
    expect(state.transactions).toBe(0);
    await importDatacenterAsns(db, optionsFor(goodFeed, { force: true }));
    expect(state.transactions).toBe(1);
  });

  it('refuses an abandoned feed, even when forced', async () => {
    const { db, state } = readOnlyDb(null);
    const later = { force: true, now: new Date('2027-01-01T04:00:00Z') };
    await expect(importDatacenterAsns(db, optionsFor(goodFeed, later))).rejects.toThrow(
      /newest announcement is from 2026-12-17/,
    );
    expect(state.transactions).toBe(0);
  });

  it('writes nothing when the download fails', async () => {
    const { db, state } = readOnlyDb(null);
    const failing = { fetchFeed: () => Promise.reject(new Error('HTTP 503')) };
    await expect(importDatacenterAsns(db, optionsFor('', failing))).rejects.toThrow('HTTP 503');
    expect(state.transactions).toBe(0);
  });
});
