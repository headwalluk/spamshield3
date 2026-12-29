/**
 * networks/import.ts — replace a source's ranges in `imported_networks`.
 *
 * See `docs/imported-networks.md` for the checks and for how to undo an import.
 */

import type { Knex } from 'knex';
import { fetchBuffer } from '../blocklist/import.js';
import { countProblems, ImportRefusedError } from '../imports/checks.js';
import { parseDropFeed } from './drop-feed.js';
import { parseIpv4Range, rangesOverlap, type Ipv4Range } from './ipv4-range.js';

export const DROP_SOURCE = {
  slug: 'spamhaus-drop',
  credit: 'The Spamhaus Project',
  url: 'https://www.spamhaus.org/drop/drop_v4.json',
} as const;

/** Ranges stop being used this long after the last successful import. */
export const IMPORT_MAX_AGE_DAYS = 14;

/** A feed not republished for this long is refused as abandoned. */
export const FEED_MAX_AGE_DAYS = 14;

/** Fewer ranges than this is refused as a broken feed. */
export const MIN_NETWORK_COUNT = 1_000;

const INSERT_CHUNK_SIZE = 1_000;
const MS_PER_DAY = 86_400_000;

/** A trusted provider's IPv4 address or range. */
export interface ProviderNetwork {
  providerName: string;
  network: string;
}

export interface NetworkImportOptions {
  dryRun: boolean;
  /** Skip the size checks only. */
  force: boolean;
  providerNetworks: readonly ProviderNetwork[];
  logger: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
  fetchFeed?: () => Promise<string>;
  now?: Date;
}

export interface NetworkImportResult {
  networks: string[];
  withheld: string[];
}

/** Download the DROP feed as text. */
async function fetchDropFeed(): Promise<string> {
  return (await fetchBuffer(DROP_SOURCE.url)).toString('utf8');
}

/** Split off the ranges that overlap a trusted provider, logging each one. */
export function withholdTrusted(
  networks: readonly string[],
  providerNetworks: readonly ProviderNetwork[],
  logger: NetworkImportOptions['logger'],
): NetworkImportResult {
  const trustedRanges: Array<ProviderNetwork & { range: Ipv4Range }> = [];
  for (const entry of providerNetworks) {
    const range = parseIpv4Range(entry.network);
    if (range === null) {
      logger.warn(`Trusted provider ${entry.providerName}: cannot read "${entry.network}"`);
    } else {
      trustedRanges.push({ ...entry, range });
    }
  }

  const result: NetworkImportResult = { networks: [], withheld: [] };
  for (const network of networks) {
    const range = parseIpv4Range(network)!;
    const trusted = trustedRanges.find((entry) => rangesOverlap(entry.range, range));
    if (trusted) {
      logger.error(
        `Withheld ${network}: it overlaps trusted provider ${trusted.providerName} (${trusted.network})`,
      );
      result.withheld.push(network);
    } else {
      result.networks.push(network);
    }
  }
  return result;
}

/** Warn about each permanent always-allow address inside an imported range. */
async function warnAboutAllowedAddresses(
  db: Knex,
  networks: readonly string[],
  logger: NetworkImportOptions['logger'],
): Promise<void> {
  const rows = await db<{ address: string; expires_when: Date | null }>('ip_always_allow')
    .distinct('address')
    .whereNull('expires_when');
  const ranges = networks.map((network) => ({ network, range: parseIpv4Range(network)! }));

  for (const { address } of rows) {
    const addressRange = parseIpv4Range(address.trim());
    const holder = addressRange && ranges.find(({ range }) => rangesOverlap(range, addressRange));
    if (holder) {
      logger.warn(`${address} is permanently always-allowed but is inside ${holder.network}`);
    }
  }
}

/** Download, check and store the DROP ranges. Throws, changing nothing, if a check fails. */
export async function importDropNetworks(
  db: Knex,
  options: NetworkImportOptions,
): Promise<NetworkImportResult> {
  const { dryRun, force, logger, fetchFeed = fetchDropFeed, now = new Date() } = options;

  const feed = parseDropFeed(await fetchFeed());
  const previous = (await db('network_sources')
    .where({ slug: DROP_SOURCE.slug })
    .first('network_count')) as { network_count: number } | undefined;

  const problems = force
    ? []
    : countProblems(feed.networks.length, previous ? Number(previous.network_count) : null, {
        minimumCount: MIN_NETWORK_COUNT,
        noun: 'ranges',
      });
  if (now.getTime() - feed.publishedAt.getTime() > FEED_MAX_AGE_DAYS * MS_PER_DAY) {
    problems.push(`the feed was last published on ${feed.publishedAt.toISOString()}`);
  }
  if (problems.length > 0) {
    throw new ImportRefusedError(problems);
  }

  const result = withholdTrusted(feed.networks, options.providerNetworks, logger);
  await warnAboutAllowedAddresses(db, result.networks, logger);
  logger.info(
    `${DROP_SOURCE.credit}: ${result.networks.length} ranges, ${result.withheld.length} withheld, ` +
      `published ${feed.publishedAt.toISOString()} (previously ${previous?.network_count ?? 'none'})`,
  );

  if (dryRun) {
    logger.info('[dry-run] Database not modified.');
  } else {
    await db.transaction(async (transaction) => {
      await transaction('imported_networks').where({ source_slug: DROP_SOURCE.slug }).delete();
      await transaction('network_sources')
        .insert({
          slug: DROP_SOURCE.slug,
          credit: DROP_SOURCE.credit,
          copyright: feed.copyright,
          terms_url: feed.termsUrl,
          published_at: feed.publishedAt,
          fetched_at: transaction.fn.now(),
          network_count: result.networks.length,
        })
        .onConflict('slug')
        .merge();
      for (let offset = 0; offset < result.networks.length; offset += INSERT_CHUNK_SIZE) {
        await transaction('imported_networks').insert(
          result.networks
            .slice(offset, offset + INSERT_CHUNK_SIZE)
            .map((network) => ({ source_slug: DROP_SOURCE.slug, network })),
        );
      }
    });
    logger.info(`Stored ${result.networks.length} ranges.`);
  }

  return result;
}

/** Remove a source and its ranges. Returns how many ranges went, or null if it wasn't there. */
export async function clearNetworkSource(db: Knex, slug: string): Promise<number | null> {
  return db.transaction(async (transaction) => {
    const removedNetworks = await transaction('imported_networks')
      .where({ source_slug: slug })
      .delete();
    const removedSources = await transaction('network_sources').where({ slug }).delete();
    return removedSources > 0 ? removedNetworks : null;
  });
}
