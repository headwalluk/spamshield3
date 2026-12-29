/** reputation/engine.ts — gathers what `calculateReputation` needs, and calls it. */

import ipaddr from 'ipaddr.js';
import type { Knex } from 'knex';
import type { BadNetworksLookup, DatacenterAsnsLookup } from '../scoring/lookups.js';
import { InvalidIpRequestError } from './errors.js';
import { calculateReputation } from './calculator.js';
import type { GeoIpLookup, IpEventCounters, IpReputation, TrustedProviderLookup } from './types.js';
import type { Logger } from '../logger.js';

/**
 * The allow-list and the event totals for one address.
 *
 * ⚠ The row order of the `UNION ALL` tells the caller which half matched. There is no time limit:
 * events count until `ss3 db clean` deletes them.
 */
const REPUTATION_QUERY = `
SELECT
	address,
	1 AS isAlwaysAllowed,
	0 AS spams,
	0 AS failedLogins,
	0 AS networkAbuses,
	0 AS vulnProbes,
	0 AS hardBlocks
FROM ip_always_allow
WHERE ip_always_allow.licence_id = ?
  AND address = ?

UNION ALL

SELECT
	address,
	0 AS isAlwaysAllowed,
	SUM(is_spam) AS spams,
	SUM(is_failed_login) AS failedLogins,
	SUM(is_abuse) AS networkAbuses,
	SUM(is_vuln_probe) AS vulnProbes,
	SUM(is_hard_block) AS hardBlocks
FROM ip_log
WHERE address = ?
GROUP BY
	ip_log.address
`;

interface ReputationRow {
  address: string;
  isAlwaysAllowed: number;
  spams: number | string | null;
  failedLogins: number | string | null;
  networkAbuses: number | string | null;
  vulnProbes: number | string | null;
  hardBlocks: number | string | null;
}

export interface ReputationEngineDependencies {
  db: Knex;
  geoip: GeoIpLookup;
  trustedProviders: TrustedProviderLookup;
  badNetworks: Pick<BadNetworksLookup, 'getAll'>;
  datacenterAsns: DatacenterAsnsLookup;
  /** Where a malformed `bad_networks` row is reported. */
  logger: Pick<Logger, 'error'>;
}

export interface ReputationEngine {
  /**
   * ⚠ Rejects an invalid address rather than returning a placeholder, exactly as
   * ss2 does — callers are expected to have validated it. `sender-ip-reputation`
   * checks `ipaddr.isValid` before calling.
   */
  getIpAddressReputation(ipAddress: string, licenceId: number): Promise<IpReputation>;
}

/** An IPv4 `bad_networks` row: the text as stored, and its parsed form. */
interface ParsedNetwork {
  network: string;
  range: [ipaddr.IPv4, number];
}

/** Malformed `bad_networks` rows already reported, so each is logged once per process. */
const reportedMalformedNetworks = new Set<string>();

/** Parsed ranges per list. A lookup reload builds a new array, so its entry is made afresh. */
const parsedNetworksByList = new WeakMap<readonly string[], readonly ParsedNetwork[]>();

/**
 * Parse a `bad_networks` row; a malformed one is logged once and skipped (null).
 *
 * ⚠ ss2 doesn't guard `parseCIDR`, so there a malformed row fails every reputation lookup.
 * Skipping it can't change a score, since a CIDR that doesn't parse can't match.
 */
function parseBadNetwork(
  badNetwork: string,
  logger: Pick<Logger, 'error'>,
): [ipaddr.IPv4 | ipaddr.IPv6, number] | null {
  let range: [ipaddr.IPv4 | ipaddr.IPv6, number] | null = null;
  try {
    range = ipaddr.parseCIDR(badNetwork);
  } catch (error) {
    if (!reportedMalformedNetworks.has(badNetwork)) {
      reportedMalformedNetworks.add(badNetwork);
      logger.error(`bad_networks row "${badNetwork}" is not a valid CIDR and is skipped`, {
        error,
      });
    }
  }
  return range;
}

/** The IPv4 ranges of a list, in order, parsed the first time that list is seen. */
function parsedNetworksFor(
  networks: readonly string[],
  logger: Pick<Logger, 'error'>,
): readonly ParsedNetwork[] {
  const cached = parsedNetworksByList.get(networks);
  if (cached !== undefined) {
    return cached;
  }

  const parsedNetworks: ParsedNetwork[] = [];
  for (const network of networks) {
    const range = parseBadNetwork(network, logger);
    // An IPv6 range can't hold an IPv4 address, and `match` throws if asked.
    if (range !== null && range[0] instanceof ipaddr.IPv4) {
      parsedNetworks.push({ network, range: [range[0], range[1]] });
    }
  }
  parsedNetworksByList.set(networks, parsedNetworks);

  return parsedNetworks;
}

/**
 * The first `bad_networks` CIDR containing this address, or null.
 *
 * ss2 keeps the last match instead, but only whether there is one affects the result.
 * ⚠ IPv6 is never matched: ss2 skips any address whose `kind()` is not `ipv4`. Reproduced.
 */
export function findBadNetwork(
  ipAddress: string,
  badNetworks: Pick<BadNetworksLookup, 'getAll'>,
  logger: Pick<Logger, 'error'>,
): string | null {
  if (!ipaddr.isValid(ipAddress)) {
    return null;
  }
  const address = ipaddr.parse(ipAddress);
  if (!(address instanceof ipaddr.IPv4)) {
    return null;
  }

  const found = parsedNetworksFor(badNetworks.getAll(), logger).find(({ range }) =>
    address.match(range),
  );

  return found?.network ?? null;
}

/** Coerce a `SUM()` result, which mysql2 may hand back as a string. */
function toCount(value: number | string | null): number {
  return typeof value === 'number' ? value : parseInt(String(value ?? '0'), 10) || 0;
}

export function createReputationEngine(
  dependencies: ReputationEngineDependencies,
): ReputationEngine {
  const { db, geoip, trustedProviders, badNetworks, datacenterAsns, logger } = dependencies;

  return {
    async getIpAddressReputation(ipAddress: string, licenceId: number): Promise<IpReputation> {
      if (!ipaddr.isValid(ipAddress)) {
        throw new InvalidIpRequestError('Invalid IP address');
      }

      const queryResult = await db.raw(REPUTATION_QUERY, [licenceId, ipAddress, ipAddress]);
      // knex/mysql2 returns [rows, fields].
      const rows = (Array.isArray(queryResult) ? queryResult[0] : queryResult) as ReputationRow[];

      // ⚠ ss2 reads `rows[0]` for both purposes: the always-allow probe and the
      // event counters. `UNION ALL` returns the always-allow arm first when it
      // matches, so a listed address shadows its own counters — which is
      // harmless only because the trusted branch skips the counters anyway.
      const firstRow = rows.length > 0 ? rows[0] : null;
      const isOnAlwaysAllowList = (firstRow?.isAlwaysAllowed ?? 0) > 0;

      const counters: IpEventCounters | null = firstRow
        ? {
            spams: toCount(firstRow.spams),
            failedLogins: toCount(firstRow.failedLogins),
            networkAbuses: toCount(firstRow.networkAbuses),
            vulnProbes: toCount(firstRow.vulnProbes),
            hardBlocks: toCount(firstRow.hardBlocks),
          }
        : null;

      const geo = geoip.getGeoData(ipAddress);
      const asn = geoip.getAsnData(ipAddress);

      return calculateReputation({
        ipAddress,
        counters,
        isOnAlwaysAllowList,
        geo,
        asn,
        isDataCenter: asn.asn !== null && datacenterAsns.includes(asn.asn),
        badNetwork: findBadNetwork(ipAddress, badNetworks, logger),
        // ⚠ ss2 only runs the provider check when the address is not on the
        // always-allow list. Preserved: the lookup is not free.
        trustedProvider: isOnAlwaysAllowList
          ? null
          : trustedProviders.getTrustedProvider(ipAddress),
      });
    },
  };
}
