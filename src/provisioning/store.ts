/**
 * provisioning/store.ts — what provisioning reads and writes, behind a seam tests can fake.
 *
 * See `docs/accounts-sites-and-keys.md` (*Provisioners*). Every account lookup is scoped to one
 * provisioner.
 */

import type { Knex } from 'knex';

/** The `provisioning_actions` names. */
export type ProvisioningAction =
  | 'account-created'
  | 'account-updated'
  | 'plan-changed'
  | 'state-changed'
  | 'key-minted'
  | 'key-updated'
  | 'key-revoked';

export interface PlanRecord {
  id: number;
  name: string;
  title: string;
  dailyQuota: number | null;
  maxSites: number | null;
  maxKeys: number | null;
  isProvisionable: boolean;
}

/** The columns provisioning may write on a `licences` row. */
export interface AccountColumns {
  email: string;
  name: string | null;
  planId: number;
  dailyQuota: number;
  maxSites: number | null;
  maxKeys: number | null;
  isPaused: boolean;
}

export interface ProvisionedAccount {
  id: number;
  externalRef: string;
  email: string | null;
  name: string | null;
  planId: number | null;
  dailyQuota: number;
  maxSites: number | null;
  maxKeys: number | null;
  isActive: boolean;
  isPaused: boolean;
  isBlocked: boolean;
}

export interface ProvisionedKey {
  id: number;
  hint: string | null;
  siteId: number | null;
  siteDomain: string | null;
  label: string | null;
  networks: string[];
}

export interface NewKey {
  accountId: number;
  siteId: number | null;
  keyHash: Buffer;
  keyHint: string;
  label: string;
  scopeNames: readonly string[];
  networks: readonly string[];
}

export interface ProvisioningLogEntry {
  provisionerAccountId: number;
  apiKeyId: number;
  accountId: number | null;
  action: ProvisioningAction;
  sourceAddress: string;
  detail: unknown;
  /** The UTC date the entry counts against for the daily caps. */
  actionDate: string;
}

export interface ProvisioningStore {
  listPlans(): Promise<PlanRecord[]>;
  findAccount(
    provisionerAccountId: number,
    externalRef: string,
  ): Promise<ProvisionedAccount | undefined>;
  findAccountIdByEmail(email: string): Promise<number | undefined>;
  createAccount(
    provisionerAccountId: number,
    externalRef: string,
    columns: AccountColumns,
  ): Promise<number>;
  updateAccount(accountId: number, columns: Partial<AccountColumns>): Promise<void>;
  callsToday(accountId: number, today: string): Promise<number>;
  listSites(accountId: number): Promise<Array<{ id: number; domain: string }>>;
  countSites(accountId: number): Promise<number>;
  findSiteByDomain(domain: string): Promise<{ id: number; accountId: number } | undefined>;
  /** Create a site, or return the existing one when another request created it first. */
  createSite(accountId: number, domain: string): Promise<{ id: number; accountId: number }>;
  /** The account's active keys. */
  listKeys(accountId: number): Promise<ProvisionedKey[]>;
  createKey(key: NewKey): Promise<number>;
  updateKey(
    keyId: number,
    changes: { label?: string; networks?: readonly string[] },
  ): Promise<void>;
  revokeKey(keyId: number): Promise<void>;
  countActions(
    provisionerAccountId: number,
    actions: readonly ProvisioningAction[],
    actionDate: string,
  ): Promise<number>;
  log(entry: ProvisioningLogEntry): Promise<void>;
}

interface AccountRow {
  id: number;
  external_ref: string;
  email: string | null;
  name: string | null;
  plan_id: number | null;
  daily_call_quota: number | string;
  max_sites: number | null;
  max_keys: number | null;
  is_active: number;
  is_paused: number;
  is_blocked: number;
}

/** `AccountColumns` as `licences` column values. */
function accountColumnValues(columns: Partial<AccountColumns>): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  if (columns.email !== undefined) {
    values['email'] = columns.email;
  }
  if (columns.name !== undefined) {
    values['name'] = columns.name;
  }
  if (columns.planId !== undefined) {
    values['plan_id'] = columns.planId;
  }
  if (columns.dailyQuota !== undefined) {
    values['daily_call_quota'] = columns.dailyQuota;
  }
  if (columns.maxSites !== undefined) {
    values['max_sites'] = columns.maxSites;
  }
  if (columns.maxKeys !== undefined) {
    values['max_keys'] = columns.maxKeys;
  }
  if (columns.isPaused !== undefined) {
    values['is_paused'] = columns.isPaused ? 1 : 0;
  }
  return values;
}

/** The production `ProvisioningStore`, on knex. */
export function createProvisioningStore(db: Knex): ProvisioningStore {
  const actionIds = async (names: readonly ProvisioningAction[]): Promise<number[]> => {
    const rows = (await db('provisioning_actions').whereIn('name', names).select('id')) as {
      id: number;
    }[];
    return rows.map((row) => Number(row.id));
  };

  return {
    listPlans: async () => {
      const rows = (await db('plans').orderBy('id').select()) as Array<{
        id: number;
        name: string;
        title: string;
        daily_call_quota: number | null;
        max_sites: number | null;
        max_keys: number | null;
        is_provisionable: number;
      }>;
      return rows.map((row) => ({
        id: Number(row.id),
        name: row.name,
        title: row.title,
        dailyQuota: row.daily_call_quota === null ? null : Number(row.daily_call_quota),
        maxSites: row.max_sites === null ? null : Number(row.max_sites),
        maxKeys: row.max_keys === null ? null : Number(row.max_keys),
        isProvisionable: Number(row.is_provisionable) > 0,
      }));
    },

    findAccount: async (provisionerAccountId, externalRef) => {
      const row = (await db('licences')
        .where({ provisioned_by_account_id: provisionerAccountId, external_ref: externalRef })
        .first(
          'id',
          'external_ref',
          'email',
          'name',
          'plan_id',
          'daily_call_quota',
          'max_sites',
          'max_keys',
          'is_active',
          'is_paused',
          'is_blocked',
        )) as AccountRow | undefined;
      return row
        ? {
            id: Number(row.id),
            externalRef: row.external_ref,
            email: row.email,
            name: row.name,
            planId: row.plan_id === null ? null : Number(row.plan_id),
            dailyQuota: Number(row.daily_call_quota),
            maxSites: row.max_sites === null ? null : Number(row.max_sites),
            maxKeys: row.max_keys === null ? null : Number(row.max_keys),
            isActive: Number(row.is_active) > 0,
            isPaused: Number(row.is_paused) > 0,
            isBlocked: Number(row.is_blocked) > 0,
          }
        : undefined;
    },

    findAccountIdByEmail: async (email) => {
      const row = (await db('licences').where({ email }).first('id')) as { id: number } | undefined;
      return row ? Number(row.id) : undefined;
    },

    createAccount: async (provisionerAccountId, externalRef, columns) => {
      const [insertedId] = await db('licences').insert({
        ...accountColumnValues(columns),
        title: columns.name ?? columns.email,
        is_active: 1,
        is_admin: 0,
        is_unmetered: 0,
        can_create_api_keys: 0,
        can_create_always_allow_ips: 1,
        can_create_always_allow_ip_groups: 1,
        provisioned_by_account_id: provisionerAccountId,
        external_ref: externalRef,
      });
      return Number(insertedId);
    },

    updateAccount: async (accountId, columns) => {
      await db('licences').where({ id: accountId }).update(accountColumnValues(columns));
    },

    callsToday: async (accountId, today) => {
      const row = (await db('api_call_log')
        .where({ licence_id: accountId, call_date: today })
        .count({ total: '*' })
        .first()) as { total: number | string } | undefined;
      return Number(row?.total ?? 0);
    },

    listSites: async (accountId) => {
      const rows = (await db('sites')
        .where({ account_id: accountId })
        .orderBy('domain')
        .select('id', 'domain')) as Array<{ id: number; domain: string }>;
      return rows.map((row) => ({ id: Number(row.id), domain: row.domain }));
    },

    countSites: async (accountId) => {
      const row = (await db('sites')
        .where({ account_id: accountId })
        .count({ total: '*' })
        .first()) as { total: number | string } | undefined;
      return Number(row?.total ?? 0);
    },

    findSiteByDomain: async (domain) => {
      const row = (await db('sites').where({ domain }).first('id', 'account_id')) as
        { id: number; account_id: number } | undefined;
      return row ? { id: Number(row.id), accountId: Number(row.account_id) } : undefined;
    },

    createSite: async (accountId, domain) => {
      await db('sites').insert({ account_id: accountId, domain }).onConflict('domain').ignore();
      const row = (await db('sites').where({ domain }).first('id', 'account_id')) as
        { id: number; account_id: number } | undefined;
      if (!row) {
        throw new Error(`site ${domain} was neither created nor found`);
      }
      return { id: Number(row.id), accountId: Number(row.account_id) };
    },

    listKeys: async (accountId) => {
      const rows = (await db('api_keys')
        .leftJoin('sites', 'sites.id', 'api_keys.site_id')
        .where({ 'api_keys.licence_id': accountId, 'api_keys.is_active': 1 })
        .orderBy('api_keys.id')
        .select({
          id: 'api_keys.id',
          hint: 'api_keys.key_hint',
          siteId: 'api_keys.site_id',
          siteDomain: 'sites.domain',
          label: 'api_keys.notes',
        })) as Array<{
        id: number;
        hint: string | null;
        siteId: number | null;
        siteDomain: string | null;
        label: string | null;
      }>;
      const networkRows = (await db('api_key_allowed_networks')
        .whereIn(
          'api_key_id',
          rows.map((row) => row.id),
        )
        .orderBy('cidr')
        .select('api_key_id', 'cidr')) as Array<{ api_key_id: number; cidr: string }>;
      const networksByKey = new Map<number, string[]>();
      for (const networkRow of networkRows) {
        const keyId = Number(networkRow.api_key_id);
        networksByKey.set(keyId, [...(networksByKey.get(keyId) ?? []), networkRow.cidr]);
      }
      return rows.map((row) => ({
        id: Number(row.id),
        hint: row.hint,
        siteId: row.siteId === null ? null : Number(row.siteId),
        siteDomain: row.siteDomain,
        label: row.label,
        networks: networksByKey.get(Number(row.id)) ?? [],
      }));
    },

    createKey: async (key) =>
      db.transaction(async (transaction) => {
        const [insertedId] = await transaction('api_keys').insert({
          licence_id: key.accountId,
          site_id: key.siteId,
          key_hash: key.keyHash,
          key_hint: key.keyHint,
          is_active: 1,
          notes: key.label,
          language: 'en',
        });
        const keyId = Number(insertedId);
        const scopeRows = (await transaction('scopes')
          .whereIn('name', key.scopeNames)
          .select('id')) as { id: number }[];
        if (scopeRows.length !== key.scopeNames.length) {
          throw new Error(`unknown scope among ${key.scopeNames.join(', ')}`);
        }
        await transaction('api_key_scopes').insert(
          scopeRows.map((scopeRow) => ({ api_key_id: keyId, scope_id: scopeRow.id })),
        );
        if (key.networks.length > 0) {
          await transaction('api_key_allowed_networks').insert(
            key.networks.map((cidr) => ({ api_key_id: keyId, cidr })),
          );
        }
        return keyId;
      }),

    updateKey: async (keyId, changes) => {
      await db.transaction(async (transaction) => {
        if (changes.label !== undefined) {
          await transaction('api_keys').where({ id: keyId }).update({ notes: changes.label });
        }
        if (changes.networks !== undefined) {
          await transaction('api_key_allowed_networks').where({ api_key_id: keyId }).delete();
          if (changes.networks.length > 0) {
            await transaction('api_key_allowed_networks').insert(
              changes.networks.map((cidr) => ({ api_key_id: keyId, cidr })),
            );
          }
        }
      });
    },

    revokeKey: async (keyId) => {
      await db('api_keys').where({ id: keyId }).update({ is_active: 0 });
    },

    countActions: async (provisionerAccountId, actions, actionDate) => {
      const row = (await db('provisioning_log')
        .where({ provisioner_account_id: provisionerAccountId, action_date: actionDate })
        .whereIn('action_id', await actionIds(actions))
        .count({ total: '*' })
        .first()) as { total: number | string } | undefined;
      return Number(row?.total ?? 0);
    },

    log: async (entry) => {
      const [actionId] = await actionIds([entry.action]);
      if (actionId === undefined) {
        throw new Error(`unknown provisioning action ${entry.action}`);
      }
      await db('provisioning_log').insert({
        provisioner_account_id: entry.provisionerAccountId,
        api_key_id: entry.apiKeyId,
        account_id: entry.accountId,
        action_id: actionId,
        source_address: entry.sourceAddress.slice(0, 45),
        detail: JSON.stringify(entry.detail),
        action_date: entry.actionDate,
      });
    },
  };
}
