/**
 * asns/ipverse-feed.ts — pick the datacenter ASNs out of the ipverse as-metadata feed.
 *
 * The feed is a JSON array of every ASN. See `docs/datacenter-asns.md` for the selection rule.
 */

import { ImportRefusedError } from '../imports/checks.js';
import type { AsnEntry } from '../lookups/datacenter-asns-sources.js';

export const IPVERSE_FEED_URL =
  'https://raw.githubusercontent.com/ipverse/as-metadata/master/as.json';

const HOSTING_CATEGORY = 'hosting';

/** Roles kept. Transit and content roles include business ISPs that ipverse calls hosting. */
const DATACENTER_ROLES: ReadonlySet<unknown> = new Set(['stub', 'access_provider']);

export interface IpverseFeed {
  /** Distinct datacenter ASNs, in feed order. */
  asns: AsnEntry[];
  /** The newest `lastAnnounced` date in the feed (YYYY-MM-DD), or null if there is none. */
  newestAnnouncement: string | null;
}

interface IpverseRecord {
  asn: number;
  metadata: { description?: unknown; category?: unknown; networkRole?: unknown };
  lastAnnounced?: unknown;
}

/** Whether an array element has the parts this parser reads. */
function isIpverseRecord(value: unknown): value is IpverseRecord {
  const record = value as Partial<IpverseRecord> | null;
  return (
    typeof record === 'object' &&
    record !== null &&
    Number.isInteger(record.asn) &&
    typeof record.metadata === 'object' &&
    record.metadata !== null
  );
}

/** Parse the feed, or throw an `ImportRefusedError` if any record isn't in the expected shape. */
export function parseIpverseFeed(text: string): IpverseFeed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ImportRefusedError([`the feed is not JSON: ${(error as Error).message}`]);
  }
  if (!Array.isArray(parsed)) {
    throw new ImportRefusedError(['the feed is not a JSON array']);
  }

  const problems: string[] = [];
  const names = new Map<number, string>();
  let newestAnnouncement: string | null = null;

  for (const [index, record] of (parsed as unknown[]).entries()) {
    if (!isIpverseRecord(record)) {
      problems.push(`record ${index + 1} has no ASN or no metadata`);
      continue;
    }

    const { asn, metadata, lastAnnounced } = record;
    if (
      typeof lastAnnounced === 'string' &&
      (newestAnnouncement === null || lastAnnounced > newestAnnouncement)
    ) {
      newestAnnouncement = lastAnnounced;
    }
    if (metadata.category === HOSTING_CATEGORY && DATACENTER_ROLES.has(metadata.networkRole)) {
      names.set(asn, typeof metadata.description === 'string' ? metadata.description : '');
    }
  }

  if (problems.length > 0) {
    throw new ImportRefusedError(problems);
  }

  return { asns: [...names].map(([asn, name]) => ({ asn, name })), newestAnnouncement };
}
