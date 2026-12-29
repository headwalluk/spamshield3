/**
 * reputation/geoip.ts — reads the MaxMind files, opened once at start-up.
 *
 * ⚠ The files are updated often, so tests must not expect a real address to stay in a country.
 */

import { readFileSync } from 'node:fs';
import { AddressNotFoundError, Reader } from '@maxmind/geoip2-node';
import ipaddr from 'ipaddr.js';
import { geoipdb } from '../scoring/config.js';
import type { CountriesLookup } from '../scoring/lookups.js';
import type { Logger } from '../logger.js';
import type { AsnData, GeoData, GeoIpLookup } from './types.js';

/** ss2's sentinel country codes. */
export const COUNTRY_CODE_INVALID_IP = 'XX';
export const COUNTRY_CODE_IGNORE_IP = '--';
export const COUNTRY_CODE_UNKNOWN = '??';
const DEFAULT_GEO_NAME_LANGUAGE = 'en';
const SOURCE_MAXMIND = 'MaxMind';

/** Run a MaxMind read: a missing record is null, and any other failure is logged and null. */
function readOrNull<Found>(
  what: string,
  ipAddress: string,
  read: () => Found,
  logger: Pick<Logger, 'error'>,
): Found | null {
  let found: Found | null = null;
  try {
    found = read();
  } catch (error) {
    // AddressNotFoundError is the normal answer for an address the database doesn't hold.
    if (!(error instanceof AddressNotFoundError)) {
      logger.error(`GeoIP ${what} lookup failed for ${ipAddress}`, { error });
    }
  }
  return found;
}

/** Minimal shape of the MaxMind readers, so the reader type never leaks out. */
interface CityLikeRecord {
  continent?: { code?: string; names?: Record<string, string> };
  country?: { isoCode?: string; names?: Record<string, string> };
  city?: { names?: Record<string, string> };
  location?: { latitude?: number; longitude?: number; timeZone?: string };
}

export interface GeoIpOptions {
  /** Directory holding the three `.mmdb` files. Defaults to ss2's config value. */
  location?: string;
  /**
   * ss2 rewrites `countryName` from its own `countries` table when
   * `config.geoipdb.useCountryNameLookup` is set — which it is. Injected because
   * the reputation engine already holds the lookup.
   */
  countries: CountriesLookup;
  /** Where an unexpected read failure is reported. */
  logger: Pick<Logger, 'error'>;
}

export function createGeoIpLookup(options: GeoIpOptions): GeoIpLookup {
  const location = options.location ?? geoipdb.location;
  const { countries, logger } = options;

  const readerCity = Reader.openBuffer(readFileSync(`${location}/GeoLite2-City.mmdb`));
  const readerCountry = Reader.openBuffer(readFileSync(`${location}/GeoLite2-Country.mmdb`));
  const readerAsn = Reader.openBuffer(readFileSync(`${location}/GeoLite2-ASN.mmdb`));

  return {
    getGeoData(ipAddress: string): GeoData {
      let addressInfo: ipaddr.IPv4 | ipaddr.IPv6 | null = null;
      let geoinfo: CityLikeRecord | null = null;
      let addressRange = 'invalid';

      if (ipaddr.isValid(ipAddress)) {
        try {
          addressInfo = ipaddr.parse(ipAddress);
          addressRange = addressInfo.range();
        } catch (error) {
          logger.error(`GeoIP could not parse ${ipAddress}`, { error });
          addressInfo = null;
        }

        // ⚠ Only unicast addresses are looked up at all — ss2 skips loopback,
        // private and reserved ranges before touching the readers.
        if (addressRange === 'unicast') {
          geoinfo = readOrNull(
            'city',
            ipAddress,
            () => readerCity.city(ipAddress) as unknown as CityLikeRecord,
            logger,
          );
          // The city database misses some addresses the country one holds.
          if (!geoinfo) {
            geoinfo = readOrNull(
              'country',
              ipAddress,
              () => readerCountry.country(ipAddress) as unknown as CityLikeRecord,
              logger,
            );
          }
        }
      }

      const record: GeoData = {
        ipAddress,
        continent: null,
        continentName: null,
        country: null,
        country3: null,
        countryName: null,
        city: null,
        timeZone: null,
        latitude: 0,
        longitude: 0,
        source: null,
      };

      if (addressRange === 'loopback' || addressRange === 'private') {
        record.countryCode2 = COUNTRY_CODE_IGNORE_IP;
      } else if (addressRange === 'invalid' || !addressInfo) {
        record.countryCode2 = COUNTRY_CODE_INVALID_IP;
      } else if (!geoinfo) {
        record.countryCode2 = COUNTRY_CODE_UNKNOWN;
        record.country = COUNTRY_CODE_UNKNOWN;
        record.countryName = 'Unknown';
      } else {
        record.source = SOURCE_MAXMIND;

        if (geoinfo.continent) {
          record.continent = geoinfo.continent.code ?? null;
          const name = geoinfo.continent.names?.[DEFAULT_GEO_NAME_LANGUAGE];
          if (name) record.continentName = name;
        }

        if (geoinfo.country) {
          record.country = geoinfo.country.isoCode ?? null;
          const name = geoinfo.country.names?.[DEFAULT_GEO_NAME_LANGUAGE];
          if (name) record.countryName = name;
        }

        const cityName = geoinfo.city?.names?.[DEFAULT_GEO_NAME_LANGUAGE];
        if (cityName) record.city = cityName;

        if (geoinfo.location) {
          // ⚠ Falsy checks, not null checks: a latitude of exactly 0 is
          // discarded and left as the initial 0. Same value either way, but the
          // branch is ss2's.
          if (geoinfo.location.latitude) record.latitude = geoinfo.location.latitude;
          if (geoinfo.location.longitude) record.longitude = geoinfo.location.longitude;
          if (geoinfo.location.timeZone) record.timeZone = geoinfo.location.timeZone;
        }
      }

      // ⚠ ss2's sanity check, including its literal `'null)'` comparison — a
      // typo for the string `'null'` that consequently never matches. Reproduced
      // because removing it would change behaviour only if a real country code
      // were ever `'null)'`, and kept visible so it is not "tidied" by accident.
      if (record.country == null || record.country === 'null)') {
        record.country = COUNTRY_CODE_UNKNOWN;
      }
      if (record.country && record.country.length !== 2) {
        record.country = COUNTRY_CODE_UNKNOWN;
      }

      const countryMeta = countries.getCountry(record.country);
      record.country3 = countryMeta.countryCode3;

      if (geoipdb.useCountryNameLookup) {
        record.countryName = countryMeta.name;
      }

      return record;
    },

    getAsnData(ipAddress: string): AsnData {
      const record: AsnData = { asn: null, asnOrg: null };

      if (!ipaddr.isValid(ipAddress)) {
        return record;
      }

      // No ASN record (private/reserved range) leaves the nulls.
      const asninfo = readOrNull('ASN', ipAddress, () => readerAsn.asn(ipAddress), logger);
      if (asninfo) {
        record.asn =
          typeof asninfo.autonomousSystemNumber === 'number'
            ? asninfo.autonomousSystemNumber
            : null;
        record.asnOrg = asninfo.autonomousSystemOrganization || null;
      }

      return record;
    },
  };
}
