/**
 * blocklist/create.ts — build the exported IP blocklist from the database.
 *
 * Ported from ss2 `src/cli/blocklist.js` (`create`). The query and threshold
 * are unchanged; the always-allow exemption is fixed. See `docs/blocklist.md`.
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ipaddr from 'ipaddr.js';
import type { Knex } from 'knex';
import { abuseThresholds } from '../scoring/config.js';

export const BLOCKLIST_FILE_NAME = 'ip-block-list.txt';

export const ALWAYS_ALLOW_REASON = 'Always allow list';

/** ss2's master query, verbatim. Row order matters — see `classifyBlocklistRows`. */
const MASTER_QUERY = `
SELECT
	address,
	1 AS 'alwaysAllow',
	0 AS 'totalSpams',
	0 AS 'totalFailedLogins',
	0 AS 'totalVulnProbes',
	0 AS 'totalNetworkAbuses',
	0 AS 'totalHardBlocks'
FROM ip_always_allow
LEFT JOIN licences
       ON licences.id = ip_always_allow.licence_id
WHERE licences.is_admin = 1
  AND licences.is_active = 1

UNION ALL

SELECT
	address,
	0 AS 'alwaysAllow',
	0 AS 'totalSpams',
	0 AS 'totalFailedLogins',
	0 AS 'totalVulnProbes',
	0 AS 'totalNetworkAbuses',
	1 AS 'totalHardBlocks'
FROM imported_blocklist
WHERE address NOT LIKE '0%'

UNION ALL

SELECT
	address,
	0 AS 'alwaysAllow',
	0 AS 'totalSpams',
	0 AS 'totalFailedLogins',
	0 AS 'totalVulnProbes',
	0 AS 'totalNetworkAbuses',
	1 AS 'totalHardBlocks'
FROM ip_always_block
WHERE address NOT LIKE '0%'

UNION  ALL

SELECT
	address,
	0 AS 'alwaysAllow',
	SUM(is_spam) AS 'totalSpams',
	SUM(is_failed_login) AS 'totalFailedLogins',
	SUM(is_vuln_probe) AS 'totalVulnProbes',
	SUM(is_abuse) AS 'totalNetworkAbuses',
	SUM(is_hard_block) AS 'totalHardBlocks'
FROM ip_log
WHERE address NOT LIKE '0%'
GROUP BY address
`;

/** One row of the master query. MariaDB returns the SUMs as strings. */
export interface BlocklistRow {
  address: string;
  alwaysAllow: number | string;
  totalSpams: number | string | null;
  totalFailedLogins: number | string | null;
  totalVulnProbes: number | string | null;
  totalNetworkAbuses: number | string | null;
  totalHardBlocks: number | string | null;
}

export interface BlocklistDecision {
  blocked: string[];
  /** Trusted or always-allowed addresses whose `ip_log` history is deleted. */
  toUnblock: string[];
  /** Skipped addresses per reason, every provider seeded at 0. */
  notBlockedCounts: Map<string, number>;
  totalRowCount: number;
}

/** ss2's `parseInt` on a column; NaN where ss2 would get NaN. */
function toCount(value: number | string | null): number {
  return Number.parseInt(String(value), 10);
}

/** One spelling per address, so `::FFFF:1.2.3.4`-style variants compare equal. */
function canonicalAddress(address: string): string {
  return ipaddr.isValid(address) ? ipaddr.process(address).toString() : address;
}

/**
 * Decide each row, in query order. Always-allowed and trusted addresses are never written.
 *
 * ⚠ Which addresses count as processed, and how a NaN total compares, are ss2's behaviour, pinned in
 * `tests/blocklist.test.ts`. See `docs/blocklist.md` §4.
 */
export function classifyBlocklistRows(
  rows: readonly BlocklistRow[],
  getTrustedProvider: (address: string) => string | null,
  providerNames: readonly string[],
): BlocklistDecision {
  const processedAddresses = new Set<string>();
  const blocked: string[] = [];
  const toUnblock: string[] = [];
  const notBlockedCounts = new Map<string, number>([[ALWAYS_ALLOW_REASON, 0]]);
  for (const providerName of providerNames) {
    notBlockedCounts.set(providerName, 0);
  }
  const tally = (reason: string): void => {
    notBlockedCounts.set(reason, (notBlockedCounts.get(reason) ?? 0) + 1);
  };

  const allowedAddresses = new Set(
    rows
      .filter((row) => toCount(row.alwaysAllow) > 0 && ipaddr.isValid(row.address))
      .map((row) => canonicalAddress(row.address)),
  );

  for (const row of rows) {
    const alwaysAllow = toCount(row.alwaysAllow);
    const totalSpams = toCount(row.totalSpams);
    const totalFailedLogins = toCount(row.totalFailedLogins);
    const totalVulnProbes = toCount(row.totalVulnProbes);
    const totalNetworkAbuses = toCount(row.totalNetworkAbuses);
    const totalHardBlocks = toCount(row.totalHardBlocks);

    if (row.address && processedAddresses.has(row.address)) {
      // Duplicate of an address already decided.
    } else if (!ipaddr.isValid(row.address)) {
      processedAddresses.add(row.address);
    } else if (
      totalSpams === 0 &&
      totalFailedLogins === 0 &&
      totalVulnProbes === 0 &&
      totalNetworkAbuses === 0 &&
      totalHardBlocks === 0
    ) {
      // No bad activity.
    } else if (alwaysAllow > 0 || allowedAddresses.has(canonicalAddress(row.address))) {
      tally(ALWAYS_ALLOW_REASON);
      processedAddresses.add(row.address);
    } else {
      const trustedProvider = getTrustedProvider(row.address);

      if (trustedProvider) {
        tally(trustedProvider);
        toUnblock.push(row.address);
        processedAddresses.add(row.address);
      } else {
        const isBlocked =
          totalHardBlocks >= 1 ||
          totalFailedLogins * 0.3 + totalVulnProbes + totalNetworkAbuses >=
            abuseThresholds.totalAbuse;

        if (isBlocked) {
          blocked.push(row.address);
          processedAddresses.add(row.address);
        }
      }
    }
  }

  return { blocked, toUnblock, notBlockedCounts, totalRowCount: rows.length };
}

/** The not-blocked tally as aligned lines, highest count first, ties alphabetical. */
export function formatNotBlocked(notBlockedCounts: ReadonlyMap<string, number>): string[] {
  const entries = [...notBlockedCounts.entries()].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );
  const labelWidth = Math.max(...entries.map(([reason]) => reason.length));
  const countWidth = Math.max(...entries.map(([, count]) => String(count).length));

  return entries.map(
    ([reason, count]) => `  ${reason.padEnd(labelWidth)} : ${String(count).padStart(countWidth)}`,
  );
}

export interface CreateOptions {
  dryRun: boolean;
  directory: string;
  getTrustedProvider: (address: string) => string | null;
  providerNames: readonly string[];
  logger: { info: (message: string) => void; warn: (message: string) => void };
}

export interface CreateResult {
  outputPath: string;
  writeCount: number;
  totalRowCount: number;
  unblockedCount: number;
}

/** Run the query, write the file atomically, and clear trusted addresses from `ip_log`. */
export async function createBlocklist(db: Knex, options: CreateOptions): Promise<CreateResult> {
  const [rows] = (await db.raw(MASTER_QUERY)) as [BlocklistRow[]];
  const decision = classifyBlocklistRows(rows, options.getTrustedProvider, options.providerNames);

  options.logger.warn('Not blocking...');
  for (const line of formatNotBlocked(decision.notBlockedCounts)) {
    options.logger.warn(line);
  }

  const outputPath = options.dryRun
    ? join(tmpdir(), `ss3-ip-block-list-${process.pid}.txt`)
    : join(options.directory, BLOCKLIST_FILE_NAME);
  const temporaryPath = `${outputPath}.tmp`;
  mkdirSync(options.dryRun ? tmpdir() : options.directory, { recursive: true });
  writeFileSync(
    temporaryPath,
    decision.blocked.length > 0 ? `${decision.blocked.join('\n')}\n` : '',
  );
  renameSync(temporaryPath, outputPath);

  const writeCount = decision.blocked.length;
  const percentage =
    decision.totalRowCount > 0 ? Math.round((100 * writeCount) / decision.totalRowCount) : 0;
  options.logger.info(`Written ${writeCount} of ${decision.totalRowCount} : ${percentage}%`);
  options.logger.info(`Output: ${outputPath}`);

  if (decision.toUnblock.length > 0) {
    options.logger.info(`Addresses to remove from the ip_log table: ${decision.toUnblock.length}`);
    if (options.dryRun) {
      options.logger.info('[dry-run] ip_log not modified.');
    } else {
      for (const address of decision.toUnblock) {
        await db('ip_log').where({ address }).delete();
      }
    }
  }

  return {
    outputPath,
    writeCount,
    totalRowCount: decision.totalRowCount,
    unblockedCount: decision.toUnblock.length,
  };
}
