/**
 * sites/attribution.ts — which site a request is for, from the key and `X-Caller`.
 *
 * See `docs/accounts-sites-and-keys.md` (*How a request is attributed*). Site keys use their pin;
 * account keys own the domains they register; fleet keys may name any site. A domain stays with its
 * first owner. Attribution never changes a response or a score.
 */

import type { FastifyRequest } from 'fastify';
import type { Knex } from 'knex';
import type { LicenceRow } from '../http/licence.js';
import { normaliseCallerDomain, siteDomainFrom } from './domains.js';

/** The site a request is attributed to. */
export interface SiteRef {
  id: number;
  accountId: number;
  domain: string;
}

/** A site as the store returns it, with whether `last_seen_at` needs stamping. */
export interface SiteRecord extends SiteRef {
  isStale: boolean;
}

/** A site as `GET /v3/account` lists it. */
export interface SiteSummary {
  id: number;
  domain: string;
  title: string | null;
  isDev: boolean;
}

/** What attribution needs from the database. */
export interface SiteStore {
  findById(siteId: number): Promise<SiteRecord | undefined>;
  findByDomain(domain: string): Promise<SiteRecord | undefined>;
  countForAccount(accountId: number): Promise<number>;
  /** Create a site, or return the existing one when another request created it first. */
  create(accountId: number, domain: string): Promise<SiteRecord>;
  listForAccount(accountId: number): Promise<SiteSummary[]>;
  touchSite(siteId: number): Promise<void>;
  touchAccount(accountId: number): Promise<void>;
}

/** The key's side of attribution. */
export interface AttributionKey {
  accountId: number;
  pinnedSiteId: number | null;
  isFleet: boolean;
  maxSites: number | null;
}

export type AttributionOutcome =
  | 'pinned'
  | 'pin-missing'
  | 'no-caller'
  | 'no-domain'
  | 'owned'
  | 'fleet'
  | 'registered'
  | 'claimed-by-other'
  | 'site-limit'
  | 'registration-off';

export interface Attribution {
  site: SiteRef | null;
  outcome: AttributionOutcome;
}

/** "Last seen over an hour ago", evaluated by the database so time zones never matter. */
const IS_STALE_SQL = '(last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL 1 HOUR)';

interface SiteRow {
  id: number;
  account_id: number;
  domain: string;
  is_stale: number;
}

function siteRecordFrom(row: SiteRow): SiteRecord {
  return {
    id: Number(row.id),
    accountId: Number(row.account_id),
    domain: row.domain,
    isStale: Number(row.is_stale) > 0,
  };
}

/** The production `SiteStore`, on knex. */
export function createSiteStore(db: Knex): SiteStore {
  const selectSite = (): Knex.QueryBuilder =>
    db('sites').first({
      id: 'id',
      account_id: 'account_id',
      domain: 'domain',
      is_stale: db.raw(IS_STALE_SQL),
    });

  const findByDomain = async (domain: string): Promise<SiteRecord | undefined> => {
    const row = (await selectSite().where({ domain })) as SiteRow | undefined;
    return row ? siteRecordFrom(row) : undefined;
  };

  return {
    findById: async (siteId) => {
      const row = (await selectSite().where({ id: siteId })) as SiteRow | undefined;
      return row ? siteRecordFrom(row) : undefined;
    },

    findByDomain,

    countForAccount: async (accountId) => {
      const row = (await db('sites')
        .where({ account_id: accountId })
        .count({ total: '*' })
        .first()) as { total: number | string } | undefined;
      return Number(row?.total ?? 0);
    },

    create: async (accountId, domain) => {
      await db('sites')
        .insert({ account_id: accountId, domain, last_seen_at: db.fn.now() })
        .onConflict('domain')
        .ignore();
      const site = await findByDomain(domain);
      if (!site) {
        throw new Error(`site ${domain} was neither created nor found`);
      }
      return site;
    },

    listForAccount: async (accountId) => {
      const rows = (await db('sites')
        .where({ account_id: accountId })
        .orderBy('domain')
        .select('id', 'domain', 'title', 'is_dev')) as {
        id: number;
        domain: string;
        title: string | null;
        is_dev: number;
      }[];
      return rows.map((row) => ({
        id: Number(row.id),
        domain: row.domain,
        title: row.title,
        isDev: Number(row.is_dev) > 0,
      }));
    },

    touchSite: async (siteId) => {
      await db('sites').where({ id: siteId }).update({ last_seen_at: db.fn.now() });
    },

    touchAccount: async (accountId) => {
      await db('licences').where({ id: accountId }).update({ last_seen_at: db.fn.now() });
    },
  };
}

/** The attribution inputs carried on a licence row. */
export function attributionKeyFrom(row: LicenceRow): AttributionKey {
  return {
    accountId: row.licence_id,
    pinnedSiteId: row.pinned_site_id ?? null,
    isFleet: Number(row.is_fleet ?? 0) > 0,
    maxSites: row.max_sites ?? null,
  };
}

/** Decide the site for a request. Writes only to register a new site or stamp `last_seen_at`. */
export async function attributeSite(
  store: SiteStore,
  key: AttributionKey,
  callerHeader: string | undefined,
  options: { autoRegister: boolean },
): Promise<Attribution> {
  let record: SiteRecord | undefined;
  let outcome: AttributionOutcome;

  if (key.pinnedSiteId !== null) {
    record = await store.findById(key.pinnedSiteId);
    outcome = record ? 'pinned' : 'pin-missing';
  } else {
    const domain = siteDomainFrom(callerHeader);
    const existing = domain === null ? undefined : await store.findByDomain(domain);

    if (domain === null) {
      outcome = normaliseCallerDomain(callerHeader ?? '') === '' ? 'no-caller' : 'no-domain';
    } else if (existing && existing.accountId === key.accountId) {
      record = existing;
      outcome = 'owned';
    } else if (existing && key.isFleet) {
      record = existing;
      outcome = 'fleet';
    } else if (existing) {
      outcome = 'claimed-by-other';
    } else if (!options.autoRegister) {
      outcome = 'registration-off';
    } else if (
      !key.isFleet &&
      key.maxSites !== null &&
      (await store.countForAccount(key.accountId)) >= key.maxSites
    ) {
      outcome = 'site-limit';
    } else {
      record = await store.create(key.accountId, domain);
      // Another account may have registered it in the same instant; first owner keeps it.
      outcome = record.accountId === key.accountId ? 'registered' : 'claimed-by-other';
      if (outcome === 'claimed-by-other') {
        record = undefined;
      }
    }
  }

  if (record?.isStale) {
    await store.touchSite(record.id);
  }

  return {
    site: record ? { id: record.id, accountId: record.accountId, domain: record.domain } : null,
    outcome,
  };
}

/** Clashes already logged by this worker, so a busy site logs once, not on every request. */
const loggedClashes = new Set<string>();
const MAX_LOGGED_CLASHES = 10_000;

/** Attribute a request to a site and stamp the account as seen; failures log and leave it null. */
export async function attributeRequest(
  store: SiteStore,
  request: FastifyRequest,
  row: LicenceRow,
  options: { autoRegister: boolean },
): Promise<void> {
  const callerHeader = request.headers['x-caller'];
  const key = attributionKeyFrom(row);

  try {
    const attribution = await attributeSite(
      store,
      key,
      typeof callerHeader === 'string' ? callerHeader : undefined,
      options,
    );
    request.site = attribution.site;
    request.attributionOutcome = attribution.outcome;

    if (attribution.outcome === 'claimed-by-other' || attribution.outcome === 'pin-missing') {
      const clashKey = `${key.accountId}:${String(callerHeader)}:${attribution.outcome}`;
      if (!loggedClashes.has(clashKey)) {
        if (loggedClashes.size >= MAX_LOGGED_CLASHES) {
          loggedClashes.clear();
        }
        loggedClashes.add(clashKey);
        request.logger.warn(
          attribution.outcome === 'pin-missing'
            ? 'API key is pinned to a site that no longer exists'
            : 'X-Caller names a site owned by another account; not attributed',
          { accountId: key.accountId, apiKeyId: row.api_key_id, caller: callerHeader },
        );
      }
    }

    if (Number(row.account_is_stale ?? 0) > 0) {
      await store.touchAccount(key.accountId);
    }
  } catch (error) {
    request.site = null;
    request.attributionOutcome = null;
    request.logger.error('site attribution failed', { error, accountId: key.accountId });
  }
}
