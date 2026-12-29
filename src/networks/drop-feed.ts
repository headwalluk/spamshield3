/**
 * networks/drop-feed.ts — parse and check the Spamhaus DROP feed.
 *
 * The feed is one JSON object per line: `{"cidr": …}` records, then one metadata record.
 * Any problem refuses the whole feed. The checks are listed in `docs/imported-networks.md`.
 */

import { ImportRefusedError } from '../imports/checks.js';
import { parseIpv4Range, rangesOverlap } from './ipv4-range.js';

/** Ranges wider than this are refused; the feed's widest is normally a /12. */
export const WIDEST_PREFIX_LENGTH = 10;

/** Private, loopback, link-local, shared, documentation, benchmarking, multicast and reserved. */
const RESERVED_NETWORKS = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
].map((network) => ({ network, range: parseIpv4Range(network)! }));

export interface DropFeed {
  /** Distinct CIDRs, in feed order. */
  networks: string[];
  copyright: string;
  termsUrl: string;
  publishedAt: Date;
}

/** Why a CIDR can't be imported, or null when it can. */
export function networkProblem(network: string): string | null {
  const range = parseIpv4Range(network);
  let problem: string | null = null;

  if (range === null) {
    problem = 'is not an IPv4 CIDR';
  } else if (!range.isCanonical) {
    problem = 'is not in standard form (missing prefix, host bits set or leading zeros)';
  } else if (range.prefixLength < WIDEST_PREFIX_LENGTH) {
    problem = `is wider than /${WIDEST_PREFIX_LENGTH}`;
  } else {
    const reserved = RESERVED_NETWORKS.find((entry) => rangesOverlap(entry.range, range));
    if (reserved) {
      problem = `overlaps reserved space (${reserved.network})`;
    }
  }

  return problem;
}

interface FeedMetadata {
  records: number;
  timestamp: number;
  copyright: string;
  terms: string;
}

/** Whether a record is a complete metadata record. */
function isMetadata(record: Record<string, unknown>): boolean {
  return (
    Number.isInteger(record['records']) &&
    Number.isInteger(record['timestamp']) &&
    typeof record['copyright'] === 'string' &&
    typeof record['terms'] === 'string'
  );
}

/** Parse the feed, or throw an `ImportRefusedError` naming every problem found. */
export function parseDropFeed(text: string): DropFeed {
  const problems: string[] = [];
  const networks: string[] = [];
  let metadata: FeedMetadata | null = null;

  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') {
      continue;
    }

    let record: Record<string, unknown> | null;
    try {
      const parsed: unknown = JSON.parse(line);
      record =
        typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
    } catch (error) {
      problems.push(`line ${index + 1} is not JSON: ${(error as Error).message}`);
      continue;
    }

    if (typeof record?.['cidr'] === 'string') {
      const problem = networkProblem(record['cidr']);
      if (problem !== null) {
        problems.push(`line ${index + 1}: "${record['cidr']}" ${problem}`);
      }
      networks.push(record['cidr']);
    } else if (record !== null && record['type'] === 'metadata' && isMetadata(record)) {
      metadata = record as unknown as FeedMetadata;
    } else {
      problems.push(`line ${index + 1} is neither a range nor complete metadata`);
    }
  }

  // Counted before removing duplicates, because the feed counts its repeats.
  if (metadata === null) {
    problems.push('there is no metadata record, so the download may be incomplete');
  } else if (metadata.records !== networks.length) {
    problems.push(`the feed says it has ${metadata.records} ranges but holds ${networks.length}`);
  }

  if (metadata === null || problems.length > 0) {
    throw new ImportRefusedError(problems);
  }

  return {
    networks: [...new Set(networks)],
    copyright: metadata.copyright,
    termsUrl: metadata.terms,
    publishedAt: new Date(metadata.timestamp * 1000),
  };
}
