/**
 * asns/import.ts — replace a source's datacenter ASNs in `imported_asns`.
 *
 * See `docs/datacenter-asns.md` for the checks and for how to undo an import.
 */

import type { Knex } from 'knex';
import { fetchBuffer } from '../blocklist/import.js';
import { countProblems, ImportRefusedError } from '../imports/checks.js';
import { IPVERSE_FEED_URL, parseIpverseFeed } from './ipverse-feed.js';

export const IPVERSE_SOURCE_SLUG = 'ipverse';

/** Fewer datacenter ASNs than this is refused as a broken feed. */
export const MIN_ASN_COUNT = 5_000;

/** A feed whose newest announcement is older than this is refused as abandoned. */
export const FEED_MAX_AGE_DAYS = 14;

/** The feed is about 70 MB. */
const FETCH_TIMEOUT_MS = 180_000;
const INSERT_CHUNK_SIZE = 1_000;
const MS_PER_DAY = 86_400_000;

export interface AsnImportOptions {
  dryRun: boolean;
  /** Skip the size checks only. */
  force: boolean;
  logger: { info: (message: string) => void };
  fetchFeed?: () => Promise<string>;
  now?: Date;
}

export interface AsnSourceRow {
  slug: string;
  fetched_at: Date;
  asn_count: number;
}

/** Download the ipverse feed as text. */
async function fetchIpverseFeed(): Promise<string> {
  return (await fetchBuffer(IPVERSE_FEED_URL, FETCH_TIMEOUT_MS)).toString('utf8');
}

/** What is wrong with the feed's age, if anything. */
function ageProblems(newestAnnouncement: string | null, now: Date): string[] {
  const newestTime = newestAnnouncement === null ? NaN : Date.parse(newestAnnouncement);
  const problems: string[] = [];
  if (Number.isNaN(newestTime)) {
    problems.push('the feed has no usable lastAnnounced date');
  } else if (now.getTime() - newestTime > FEED_MAX_AGE_DAYS * MS_PER_DAY) {
    problems.push(`the feed's newest announcement is from ${newestAnnouncement}`);
  }
  return problems;
}

/** Download, check and store the ASNs. Throws, changing nothing, if a check fails. */
export async function importDatacenterAsns(
  db: Knex,
  options: AsnImportOptions,
): Promise<readonly number[]> {
  const { dryRun, force, logger, fetchFeed = fetchIpverseFeed, now = new Date() } = options;

  const feed = parseIpverseFeed(await fetchFeed());
  const asns = feed.asns.map((entry) => entry.asn);
  const previous = (await db('asn_sources')
    .where({ slug: IPVERSE_SOURCE_SLUG })
    .first('asn_count')) as { asn_count: number } | undefined;

  const problems = ageProblems(feed.newestAnnouncement, now);
  if (!force) {
    problems.push(
      ...countProblems(asns.length, previous ? Number(previous.asn_count) : null, {
        minimumCount: MIN_ASN_COUNT,
        noun: 'datacenter ASNs',
      }),
    );
  }
  if (problems.length > 0) {
    throw new ImportRefusedError(problems);
  }

  logger.info(
    `${IPVERSE_SOURCE_SLUG}: ${asns.length} datacenter ASNs, newest announcement ` +
      `${feed.newestAnnouncement} (previously ${previous?.asn_count ?? 'none'})`,
  );

  if (dryRun) {
    logger.info('[dry-run] Database not modified.');
  } else {
    await db.transaction(async (transaction) => {
      await transaction('imported_asns').where({ source_slug: IPVERSE_SOURCE_SLUG }).delete();
      await transaction('asn_sources')
        .insert({
          slug: IPVERSE_SOURCE_SLUG,
          fetched_at: transaction.fn.now(),
          asn_count: asns.length,
        })
        .onConflict('slug')
        .merge();
      for (let offset = 0; offset < asns.length; offset += INSERT_CHUNK_SIZE) {
        await transaction('imported_asns').insert(
          asns
            .slice(offset, offset + INSERT_CHUNK_SIZE)
            .map((asn) => ({ source_slug: IPVERSE_SOURCE_SLUG, asn })),
        );
      }
    });
    logger.info(`Stored ${asns.length} ASNs.`);
  }

  return asns;
}

/** Every imported source, with its size and last import. */
export async function readAsnSources(db: Knex): Promise<AsnSourceRow[]> {
  return (await db('asn_sources').select('slug', 'fetched_at', 'asn_count')) as AsnSourceRow[];
}

/** Remove a source and its ASNs. Returns how many ASNs went, or null if it wasn't there. */
export async function clearAsnSource(db: Knex, slug: string): Promise<number | null> {
  return db.transaction(async (transaction) => {
    const removedAsns = await transaction('imported_asns').where({ source_slug: slug }).delete();
    const removedSources = await transaction('asn_sources').where({ slug }).delete();
    return removedSources > 0 ? removedAsns : null;
  });
}
