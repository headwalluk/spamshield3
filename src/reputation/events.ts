/**
 * reputation/events.ts — records an event against an address.
 *
 * One row per event, with its type as five flags. The database derives `event_date`.
 */

import ipaddr from 'ipaddr.js';
import type { Knex } from 'knex';
import type { GeoIpLookup } from './types.js';

/**
 * The event types.
 *
 * ⚠ `always-allow` has no flag, so logging one adds an all-zero row, which clears a bad network's
 * `isHardBlocked`. See `docs/parity.md` (*Reputation*).
 */
export const IP_LOG_EVENT_TYPES = [
  'spam',
  'failed-login',
  'vuln-probe',
  'abuse',
  'hard-block',
  'always-allow',
] as const;

export type IpLogEventType = (typeof IP_LOG_EVENT_TYPES)[number];

/** The licence an event is attributed to. Only the hostname is recorded. */
export interface EventLicence {
  clientHostName?: string | null;
}

export interface IpEventLogger {
  /**
   * Record one abuse event against an address.
   *
   * ⚠ Rejects rather than resolving quietly on a bad address or an unknown
   * event name, as ss2 does — a caller that logs junk should hear about it.
   */
  logIpEvent(
    ipAddress: string,
    eventName: string,
    licence?: EventLicence | undefined,
  ): Promise<void>;
}

export interface IpEventLoggerDependencies {
  db: Knex;
  geoip: GeoIpLookup;
}

function isKnownEventType(eventName: string): eventName is IpLogEventType {
  return (IP_LOG_EVENT_TYPES as readonly string[]).includes(eventName);
}

export function createIpEventLogger(dependencies: IpEventLoggerDependencies): IpEventLogger {
  const { db, geoip } = dependencies;

  return {
    async logIpEvent(
      ipAddress: string,
      eventName: string,
      licence?: EventLicence | undefined,
    ): Promise<void> {
      if (!ipaddr.isValid(ipAddress)) {
        throw new Error(`Invalid IP address: ${ipAddress}`);
      }
      if (!isKnownEventType(eventName)) {
        throw new Error(`Unhandled event: ${eventName}`);
      }

      // ⚠ ss2 records `getCountryCode2`, which is `getGeoData().country` — the
      // sanity-checked field, not `countryCode2`. They differ: a private address
      // gets `countryCode2 = '--'` but `country = '??'`, and it is `'??'` that
      // reaches the column.
      const country = geoip.getGeoData(ipAddress).country ?? '??';

      // Without a licence, the event is recorded with no caller.
      const caller = licence?.clientHostName ?? null;

      await db('ip_log').insert({
        address: ipAddress,
        is_spam: eventName === 'spam',
        is_failed_login: eventName === 'failed-login',
        is_vuln_probe: eventName === 'vuln-probe',
        is_abuse: eventName === 'abuse',
        is_hard_block: eventName === 'hard-block',
        country,
        caller,
      });
    },
  };
}
