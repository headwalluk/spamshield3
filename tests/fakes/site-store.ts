/**
 * An in-memory `SiteStore`, so attribution runs in tests without a database.
 */

import type { SiteRecord, SiteStore, SiteSummary } from '../../src/sites/attribution.js';

export interface MemorySiteStore extends SiteStore {
  sites: Map<number, SiteRecord & { title: string | null; isDev: boolean }>;
  touchedSites: number[];
  touchedAccounts: number[];
}

/** A store holding `seed` sites, recording every touch. */
export function createMemorySiteStore(
  seed: ReadonlyArray<{ id: number; accountId: number; domain: string; isStale?: boolean }> = [],
): MemorySiteStore {
  const sites = new Map<number, SiteRecord & { title: string | null; isDev: boolean }>();
  for (const site of seed) {
    sites.set(site.id, { ...site, isStale: site.isStale ?? false, title: null, isDev: false });
  }
  const touchedSites: number[] = [];
  const touchedAccounts: number[] = [];

  const findByDomain = (domain: string): SiteRecord | undefined =>
    [...sites.values()].find((site) => site.domain === domain);

  return {
    sites,
    touchedSites,
    touchedAccounts,
    findById: (siteId) => Promise.resolve(sites.get(siteId)),
    findByDomain: (domain) => Promise.resolve(findByDomain(domain)),
    countForAccount: (accountId) =>
      Promise.resolve([...sites.values()].filter((site) => site.accountId === accountId).length),
    create: (accountId, domain) => {
      const existing = findByDomain(domain);
      if (existing) {
        return Promise.resolve(existing);
      }
      const siteId = Math.max(0, ...sites.keys()) + 1;
      const site = { id: siteId, accountId, domain, isStale: false, title: null, isDev: false };
      sites.set(siteId, site);
      return Promise.resolve(site);
    },
    listForAccount: (accountId) =>
      Promise.resolve(
        [...sites.values()]
          .filter((site) => site.accountId === accountId)
          .sort((first, second) => first.domain.localeCompare(second.domain))
          .map((site): SiteSummary => ({
            id: site.id,
            domain: site.domain,
            title: site.title,
            isDev: site.isDev,
          })),
      ),
    touchSite: (siteId) => {
      touchedSites.push(siteId);
      return Promise.resolve();
    },
    touchAccount: (accountId) => {
      touchedAccounts.push(accountId);
      return Promise.resolve();
    },
  };
}
