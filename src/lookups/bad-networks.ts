/**
 * lookups/bad-networks.ts — CIDR ranges with a bad reputation.
 *
 * The hand-entered `bad_networks` rows, as in ss2 `src/lookups/bad-networks.js`, then the ranges
 * of every imported source that hasn't expired (`docs/imported-networks.md`). Consumed by IP
 * reputation (`isBadNetwork`) and `GET /bad-networks`. Matching is the caller's job.
 */

import type { Knex } from 'knex';
import { IMPORT_MAX_AGE_DAYS } from '../networks/import.js';
import { readNetworkSources, type NetworkSourceRow } from '../networks/sources.js';
import type { BadNetworksLookup, NetworkSource } from '../scoring/lookups.js';
import { createLookupStore, SILENT_LOGGER, type LookupLogger, type LookupStore } from './store.js';

export interface BadNetworkRow {
  network: string;
}

interface BadNetworksStore {
  networks: string[];
  sources: NetworkSource[];
}

const EMPTY: BadNetworksStore = { networks: [], sources: [] };

/** A source as `GET /bad-networks` reports it. */
function toNetworkSource(row: NetworkSourceRow): NetworkSource {
  return {
    source: row.slug,
    credit: row.credit,
    copyright: row.copyright,
    termsUrl: row.terms_url,
    publishedAt: new Date(row.published_at).toISOString(),
  };
}

/** The merged bad-networks lookup. */
export function createBadNetworksLookup(
  db: Knex,
  logger: LookupLogger = SILENT_LOGGER,
): BadNetworksLookup & LookupStore<BadNetworksStore> {
  const reportedExpired = new Set<string>();

  /** The sources in use, logging one that has expired once until it recovers. */
  const currentSources = (rows: readonly NetworkSourceRow[]): NetworkSourceRow[] =>
    rows.filter((row) => {
      const isExpired = Number(row.is_expired) > 0;
      if (!isExpired) {
        reportedExpired.delete(row.slug);
      } else if (!reportedExpired.has(row.slug)) {
        reportedExpired.add(row.slug);
        logger.error(
          `Imported networks from ${row.slug} are no longer used: the last successful import was ` +
            `over ${IMPORT_MAX_AGE_DAYS} days ago. Run 'ss3 networks import'.`,
        );
      }
      return !isExpired;
    });

  const store = createLookupStore<BadNetworksStore, BadNetworksStore>(
    'bad-networks',
    async () => {
      const manualRows = await db<BadNetworkRow>('bad_networks').select('network');
      const sources = currentSources(await readNetworkSources(db));
      const networks = manualRows.map((row) => row.network);

      for (const source of sources) {
        const importedRows = (await db('imported_networks')
          .where({ source_slug: source.slug })
          .select('network')) as BadNetworkRow[];
        networks.push(...importedRows.map((row) => row.network));
      }

      return [{ networks: [...new Set(networks)], sources: sources.map(toNetworkSource) }];
    },
    ([loaded = EMPTY]) => ({ store: loaded, count: loaded.networks.length }),
    EMPTY,
  );

  return {
    ...store,
    getAll: () => store.get().networks,
    getSources: () => store.get().sources,
  };
}
