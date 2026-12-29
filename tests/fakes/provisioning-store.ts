/**
 * An in-memory `ProvisioningStore`, so the provisioning rules run in tests without a database.
 */

import type {
  AccountColumns,
  NewKey,
  PlanRecord,
  ProvisionedAccount,
  ProvisioningLogEntry,
  ProvisioningStore,
} from '../../src/provisioning/store.js';

export const TEST_PLANS: PlanRecord[] = [
  {
    id: 1,
    name: 'freelancer',
    title: 'Freelancer',
    dailyQuota: 50,
    maxSites: 20,
    maxKeys: 20,
    isProvisionable: true,
  },
  {
    id: 2,
    name: 'agency',
    title: 'Agency',
    dailyQuota: 250,
    maxSites: 100,
    maxKeys: 100,
    isProvisionable: true,
  },
  {
    id: 3,
    name: 'custom',
    title: 'Custom',
    dailyQuota: null,
    maxSites: null,
    maxKeys: null,
    isProvisionable: false,
  },
];

interface MemoryAccount extends ProvisionedAccount {
  provisionerAccountId: number | null;
}

interface MemoryKey extends NewKey {
  id: number;
  isActive: boolean;
}

export interface MemoryProvisioningStore extends ProvisioningStore {
  accounts: Map<number, MemoryAccount>;
  sites: Map<number, { id: number; accountId: number; domain: string }>;
  keys: Map<number, MemoryKey>;
  entries: ProvisioningLogEntry[];
}

/** A store with the standard plans and nothing else, unless seeded through its maps. */
export function createMemoryProvisioningStore(): MemoryProvisioningStore {
  const accounts = new Map<number, MemoryAccount>();
  const sites = new Map<number, { id: number; accountId: number; domain: string }>();
  const keys = new Map<number, MemoryKey>();
  const entries: ProvisioningLogEntry[] = [];
  let nextId = 1000;

  const applyColumns = (account: MemoryAccount, columns: Partial<AccountColumns>): void => {
    Object.assign(account, columns);
  };

  return {
    accounts,
    sites,
    keys,
    entries,
    listPlans: () => Promise.resolve(TEST_PLANS.map((plan) => ({ ...plan }))),
    findAccount: (provisionerAccountId, externalRef) =>
      Promise.resolve(
        [...accounts.values()].find(
          (account) =>
            account.provisionerAccountId === provisionerAccountId &&
            account.externalRef === externalRef,
        ),
      ),
    findAccountIdByEmail: (email) =>
      Promise.resolve([...accounts.values()].find((account) => account.email === email)?.id),
    createAccount: (provisionerAccountId, externalRef, columns) => {
      nextId += 1;
      const account: MemoryAccount = {
        id: nextId,
        externalRef,
        provisionerAccountId,
        isActive: true,
        isBlocked: false,
        ...columns,
      };
      accounts.set(account.id, account);
      return Promise.resolve(account.id);
    },
    updateAccount: (accountId, columns) => {
      const account = accounts.get(accountId);
      if (account) {
        applyColumns(account, columns);
      }
      return Promise.resolve();
    },
    callsToday: () => Promise.resolve(7),
    listSites: (accountId) =>
      Promise.resolve(
        [...sites.values()]
          .filter((site) => site.accountId === accountId)
          .map((site) => ({ id: site.id, domain: site.domain })),
      ),
    countSites: (accountId) =>
      Promise.resolve([...sites.values()].filter((site) => site.accountId === accountId).length),
    findSiteByDomain: (domain) => {
      const site = [...sites.values()].find((entry) => entry.domain === domain);
      return Promise.resolve(site ? { id: site.id, accountId: site.accountId } : undefined);
    },
    createSite: (accountId, domain) => {
      const existing = [...sites.values()].find((entry) => entry.domain === domain);
      nextId += 1;
      const site = existing ?? { id: nextId, accountId, domain };
      sites.set(site.id, site);
      return Promise.resolve({ id: site.id, accountId: site.accountId });
    },
    listKeys: (accountId) =>
      Promise.resolve(
        [...keys.values()]
          .filter((key) => key.accountId === accountId && key.isActive)
          .map((key) => ({
            id: key.id,
            hint: key.keyHint,
            siteId: key.siteId,
            siteDomain: key.siteId === null ? null : (sites.get(key.siteId)?.domain ?? null),
            label: key.label,
            networks: [...key.networks],
          })),
      ),
    createKey: (key) => {
      nextId += 1;
      keys.set(nextId, { ...key, id: nextId, isActive: true });
      return Promise.resolve(nextId);
    },
    updateKey: (keyId, changes) => {
      const key = keys.get(keyId);
      if (key && changes.label !== undefined) {
        key.label = changes.label;
      }
      if (key && changes.networks !== undefined) {
        key.networks = [...changes.networks];
      }
      return Promise.resolve();
    },
    revokeKey: (keyId) => {
      const key = keys.get(keyId);
      if (key) {
        key.isActive = false;
      }
      return Promise.resolve();
    },
    countActions: (provisionerAccountId, actions, actionDate) =>
      Promise.resolve(
        entries.filter(
          (entry) =>
            entry.provisionerAccountId === provisionerAccountId &&
            entry.actionDate === actionDate &&
            actions.includes(entry.action),
        ).length,
      ),
    log: (entry) => {
      entries.push(entry);
      return Promise.resolve();
    },
  };
}
