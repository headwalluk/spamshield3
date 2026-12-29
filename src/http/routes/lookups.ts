/**
 * http/routes/lookups.ts — the legacy read-only routes: status, account and rule lists.
 *
 * ⚠ `GET /status` and `GET /message` answer without a key.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Knex } from 'knex';
import type { ClassifierRegistry } from '../../scoring/message-checker.js';
import type { BadFieldsLookup, CountriesLookup } from '../../scoring/lookups.js';
import { sendData, sendError, type ServerInfo } from '../responder.js';
import type { ServiceRegistry } from '../metering.js';
import { Tier, tier } from '../guards.js';

export interface LookupRouteOptions {
  db: Knex;
  classifiers: ClassifierRegistry;
  services: ServiceRegistry;
  badFields: BadFieldsLookup;
  countries: CountriesLookup;
  apiName: string;
  apiVersion: string;
  /** ss2's admin-only `status.adminInfo`. Leaks the bind address, so it is gated. */
  serverInfo: ServerInfo;
}

/** ss2's `getRecentBadCountries` constants, kept together and named. */
const RECENT_BAD_COUNTRIES = {
  numberOfDays: 3,
  maxCountries: 15,
  /**
   * Countries left out of the recent-abuse half of the query, because real traffic is expected from them.
   */
  excludedCountryCodes: ['US', 'GB', 'DE', 'CA', 'DE', 'FR', 'ES', 'IT', 'NL'],
  minimumAbuses: 100,
} as const;

interface BadCountryRow {
  country_code2: string | null;
  countryName: string | null;
  totalAbusesAndBlocks: number | string | null;
}

export function registerLookupRoutes(app: FastifyInstance, options: LookupRouteOptions): void {
  const { db, classifiers, services, badFields, countries, apiName, apiVersion, serverInfo } =
    options;

  // ── Tier 1 — licence resolved but not enforced ───────────────────────────

  app.get('/status', tier(Tier.Resolved), async (request, reply) => {
    const status: Record<string, unknown> = {
      services: services.describe(),
      name: apiName,
      version: apiVersion,
    };

    // ⚠ Admin-only, and it leaks the bind address, so it stays conditional.
    if (request.licence.isAdmin) {
      status['adminInfo'] = serverInfo;
    }

    return sendData(request, reply, status, 'status');
  });

  app.get('/message', tier(Tier.Resolved), async (request, reply) => {
    // ⚠ Keyed by slug, and only enabled classifiers appear. ss2 emits four
    // fields per classifier — not the same set as `/message/classifier` below,
    // which returns the registrations wholesale. Two shapes, both contract.
    const status = {
      classifiers: Object.fromEntries(
        classifiers.registrations
          .filter((registration) => registration.isEnabled)
          .map((registration) => [
            registration.slug,
            {
              name: registration.name,
              canBeBypassed: registration.canBeBypassed,
              description: registration.description,
              tier: registration.tier,
            },
          ]),
      ),
    };

    return sendData(request, reply, status, 'status');
  });

  // ── Tier 2 — a valid licence ─────────────────────────────────────────────

  app.get('/account', tier(Tier.Valid), async (request, reply) => {
    // ⚠ Exactly these six properties, in this order. ss2 builds the object by
    // iterating a literal list, and the plugin reads `account.isActive`.
    const licence = request.licence;
    const account = {
      callsMadeToday: licence.callsMadeToday,
      callsRemaining: licence.callsRemaining,
      dailyQuota: licence.dailyQuota,
      isActive: licence.isActive,
      isUnmetered: licence.isUnmetered,
      language: licence.language,
    };

    return sendData(request, reply, account, 'account');
  });

  app.get('/bad-field', tier(Tier.Valid), async (request, reply) =>
    // ⚠ The plugin requires each entry to carry a `value`.
    sendData(request, reply, badFields.getValues(), 'badField'),
  );

  app.get('/country', tier(Tier.Valid), async (request, reply) =>
    sendData(request, reply, countries.getValues(), 'country'),
  );

  app.get('/message/classifier', tier(Tier.Valid), async (request, reply) =>
    // ⚠ ss2 sends its registration array as-is. Its `callback` property is a
    // function, which JSON silently drops — so the wire shape is the metadata
    // only. Reproduced by sending the metadata explicitly rather than relying on
    // a serialisation accident. The plugin requires each entry to have a `name`.
    sendData(
      request,
      reply,
      classifiers.registrations.map((registration) => ({
        slug: registration.slug,
        name: registration.name,
        tier: registration.tier,
        isEnabled: registration.isEnabled,
        canBeBypassed: registration.canBeBypassed,
        description: registration.description,
      })),
      'classifier',
    ),
  );

  app.get(
    '/status/bad-countries',
    tier(Tier.Valid),
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        // ss2's UNION: countries with heavy recent abuse, plus every country
        // carrying a standing score (which enter with a total of 0).
        const rows = (await db.raw(
          `
SELECT
  countries.country_code2,
  countries.name AS countryName,
  SUM(ip_log.is_failed_login + ip_log.is_vuln_probe + ip_log.is_abuse + is_hard_block) AS totalAbusesAndBlocks
FROM ip_log
LEFT JOIN countries
       ON ip_log.country = countries.country_code2
WHERE event_time >= NOW() - INTERVAL ? DAY
  AND countries.country_code2 NOT IN (${RECENT_BAD_COUNTRIES.excludedCountryCodes.map(() => '?').join(', ')})
GROUP BY countries.country_code2
HAVING SUM(ip_log.is_failed_login + ip_log.is_vuln_probe + ip_log.is_abuse + is_hard_block) > ?
UNION ALL
SELECT
  countries.country_code2,
  countries.name AS countryName,
  0 AS totalAbusesAndBlocks
FROM countries
WHERE countries.score > 0
`,
          [
            RECENT_BAD_COUNTRIES.numberOfDays,
            ...RECENT_BAD_COUNTRIES.excludedCountryCodes,
            RECENT_BAD_COUNTRIES.minimumAbuses,
          ],
        )) as [BadCountryRow[]];

        return sendData(request, reply, rankBadCountries(rows[0]), 'countries');
      } catch (error) {
        request.logger.error('recent-bad-countries query failed', { error });
        return sendError(request, reply, 500, 'Internal error');
      }
    },
  );
}

/**
 * Rank the query's rows and keep the first for each country.
 *
 * ⚠ Sorted as text: the total padded with zeros, then the country code, which breaks ties. Recent
 * abuse comes first in the rows, so its totals win over the standing scores.
 */
function rankBadCountries(rows: BadCountryRow[]): Array<{
  countryCode2: string;
  countryName: string | null;
  totalAbusesAndBlocks: number | string | null;
}> {
  const recordsByKey = new Map<string, (typeof rows)[number] & { countryCode2: string }>();
  const foundCountryCodes: string[] = [];

  for (const row of rows) {
    // ⚠ ss2 tests with `Object.prototype.toString` and falls back to '??' for a
    // null country code — which the LEFT JOIN can produce.
    const countryCode2 =
      typeof row.country_code2 === 'string' ? row.country_code2.toLowerCase() : '??';

    const recordKey = String(row.totalAbusesAndBlocks).padStart(10, '0') + countryCode2;

    if (!foundCountryCodes.includes(countryCode2)) {
      recordsByKey.set(recordKey, { ...row, countryCode2 });
      foundCountryCodes.push(countryCode2);
    }
  }

  return [...recordsByKey.keys()]
    .sort()
    .reverse()
    .slice(0, RECENT_BAD_COUNTRIES.maxCountries)
    .map((recordKey) => {
      const row = recordsByKey.get(recordKey);
      return {
        countryCode2: row?.countryCode2 ?? '??',
        countryName: row?.countryName ?? null,
        totalAbusesAndBlocks: row?.totalAbusesAndBlocks ?? 0,
      };
    });
}
