/** reputation/allow-list.ts — writes the always-allow list, and deletes an address's events. */

import ipaddr from 'ipaddr.js';
import type { Knex } from 'knex';
import { InvalidIpRequestError } from './errors.js';
import { IP_LOG_EVENT_TYPES } from './events.js';
import type { ReputationEngine } from './engine.js';

/** The width of `ip_always_allow.group`. A database in strict mode refuses a longer name. */
const MAX_GROUP_LENGTH = 100;

/** An entry as `getAllowList` returns it — ss2's camelCase mapping. */
export interface AllowListEntry {
  address: string;
  group: string;
  addedWhen: Date;
  expiresWhen: Date | null;
}

/**
 * ss2's `sanitisedGroupName`: lower-case, then every character outside
 * `[a-z0-9]` becomes a hyphen. Returns `null` for an absent or empty name —
 * ss2's commented-out `'general'` default lives at the *call site*, not here,
 * and the two callers treat null differently, so the split matters.
 */
export function sanitiseGroupName(groupName: string | null | undefined): string | null {
  if (!groupName) {
    return null;
  }
  return groupName.toLowerCase().replace(/[^a-z0-9]/g, '-');
}

/**
 * A time in the server's own timezone, for a `DATETIME` column.
 *
 * ⚠ The shift is intentional: the column has no timezone and is compared with the server's clock.
 * Without it, every expiry would move by the UTC offset.
 */
export function toServerDateTimeString(date: Date): string {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return shifted.toISOString().split('.')[0]!;
}

export interface AllowListManager {
  /**
   * Add an address to this licence's always-allow list.
   *
   * ⚠ **Delete-then-insert, not an update.** ss2 removes any existing row for
   * the (licence, address) pair and writes a fresh one, so `added_when` resets
   * and the previous group is discarded rather than merged.
   */
  addToAllowList(
    licenceId: number,
    ipAddress: string,
    groupName?: string | null,
    ttlInSeconds?: number | string | null,
  ): Promise<void>;

  getAllowList(licenceId: number, groupName?: string | null): Promise<AllowListEntry[]>;

  /**
   * Clear logged events for an address.
   *
   * ⚠ See the implementation: only `'all'` does anything.
   */
  resetIpEvents(ipAddress: string, event: string): Promise<void>;
}

export interface AllowListDependencies {
  db: Knex;
  /**
   * Needed only for the country code stamped onto the row — ss2 runs a **full
   * reputation lookup** (a UNION query plus three MaxMind reads) to obtain one
   * two-character string. Preserved because the value written must match.
   */
  reputation: ReputationEngine;
}

export function createAllowListManager(dependencies: AllowListDependencies): AllowListManager {
  const { db, reputation } = dependencies;

  return {
    async addToAllowList(
      licenceId: number,
      ipAddress: string,
      groupName: string | null = null,
      ttlInSeconds: number | string | null = null,
    ): Promise<void> {
      if (!ipaddr.isValid(ipAddress)) {
        throw new InvalidIpRequestError('Invalid IP address');
      }

      const existing = (await db('ip_always_allow')
        .where({ licence_id: licenceId, address: ipAddress })
        .first('address', 'group', 'expires_when')) as
        { address: string; group: string; expires_when: Date | null } | undefined;

      // ⚠ A permanent entry cannot be downgraded to a temporary one. The reverse
      // is allowed, as is permanent-over-permanent. Note the comparison is
      // against the *raw* argument, before the parseInt below, so the string
      // '60' counts as > 0 here exactly as it does in ss2.
      if (existing && !existing.expires_when && Number(ttlInSeconds) > 0) {
        throw new InvalidIpRequestError(
          `Address ${ipAddress} is already set to never expire in the always-allow list`,
        );
      }

      // ⚠ A full reputation lookup, for the country code alone.
      const ipAddressReputation = await reputation.getIpAddressReputation(ipAddress, licenceId);

      // ss2 falls back to 'general' here rather than inside sanitiseGroupName.
      const group = (sanitiseGroupName(groupName) ?? 'general').slice(0, MAX_GROUP_LENGTH);

      // ⚠ `parseInt(null)` is NaN, which becomes 0 — i.e. no expiry. An absent
      // or unparseable TTL means permanent, not "expire immediately".
      const parsedTtl = parseInt(String(ttlInSeconds), 10);
      const ttl = Number.isNaN(parsedTtl) ? 0 : parsedTtl;

      const row: Record<string, unknown> = {
        country: ipAddressReputation.country,
        licence_id: licenceId,
        address: ipAddress,
        group,
      };

      if (ttl > 0) {
        const expiresWhen = new Date();
        expiresWhen.setSeconds(expiresWhen.getSeconds() + ttl);
        row['expires_when'] = toServerDateTimeString(expiresWhen);
      }

      // Together, so a failed insert leaves the previous entry in place.
      await db.transaction(async (transaction) => {
        await transaction('ip_always_allow')
          .where({ licence_id: licenceId, address: ipAddress })
          .delete();
        await transaction('ip_always_allow').insert(row);
      });
    },

    async getAllowList(
      licenceId: number,
      groupName: string | null = null,
    ): Promise<AllowListEntry[]> {
      const query = db('ip_always_allow')
        .where({ licence_id: licenceId })
        .select('licence_id', 'group', 'address', 'added_when', 'expires_when');

      const group = sanitiseGroupName(groupName);
      if (group) {
        void query.andWhere({ group });
      }

      const rows = (await query) as {
        group: string;
        address: string;
        added_when: Date;
        expires_when: Date | null;
      }[];

      return rows.map((row) => ({
        address: row.address,
        group: row.group,
        addedWhen: row.added_when,
        expiresWhen: row.expires_when,
      }));
    },

    async resetIpEvents(ipAddress: string, event: string): Promise<void> {
      if (!ipaddr.isValid(ipAddress)) {
        throw new InvalidIpRequestError('Invalid IP address');
      }
      if (event === undefined || event === null) {
        throw new Error('Property not specified: event');
      }

      if (event === 'all') {
        // ⚠ Deletes the events for every account, because `ip_log` has no licence column. The route needs an
        // admin key and logs each reset.
        await db('ip_log').where({ address: ipAddress }).delete();
        return;
      }

      if (!(IP_LOG_EVENT_TYPES as readonly string[]).includes(event)) {
        throw new Error(`Invalid event: ${event}`);
      }

      // Any other event does nothing here. The route refuses it before this is called.
    },
  };
}
