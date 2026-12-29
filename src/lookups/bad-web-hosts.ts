/**
 * lookups/bad-web-hosts.ts — host names with a bad reputation.
 *
 * Held as an exact map, plus the `can_be_partial` hosts, which also match their subdomains.
 */

import type { Knex } from 'knex';
import type { BadWebHostsLookup } from '../scoring/lookups.js';
import { urlScanner } from '../scoring/config.js';
import {
  createLookupStore,
  emptyRuleMap,
  toFlag,
  toScore,
  type BuiltStore,
  type LookupStore,
} from './store.js';

export interface BadWebHostRow {
  fqdn: string;
  score: unknown;
  canBePartial: unknown;
}

export interface BadWebHostsStore {
  hosts: Record<string, number>;
  partials: string[];
}

const EMPTY: BadWebHostsStore = { hosts: emptyRuleMap(), partials: [] };

export function buildBadWebHosts(rows: readonly BadWebHostRow[]): BuiltStore<BadWebHostsStore> {
  const hosts = emptyRuleMap<number>();
  const partials: string[] = [];

  for (const row of rows) {
    hosts[row.fqdn] = toScore(row.score);

    if (toFlag(row.canBePartial) && !partials.includes(row.fqdn)) {
      partials.push(row.fqdn);
    }
  }

  return { store: { hosts, partials }, count: Object.keys(hosts).length };
}

/**
 * An exact match, or else the first partial rule the host ends with.
 *
 * ⚠ A dot is always added in front of a partial. So one stored as `.example.com` never matches, and
 * `example.com` matches its subdomains but not itself.
 */
export function scoreWebHost(store: BadWebHostsStore, fqdn: string | null | undefined): number {
  if (!fqdn) {
    return 0.0;
  }

  const exactScore = store.hosts[fqdn];
  if (typeof exactScore !== 'undefined') {
    return exactScore;
  }

  let score = 0.0;

  for (const partial of store.partials) {
    const suffix = partial === '.' ? partial : `.${partial}`;

    if (fqdn.length > suffix.length && fqdn.endsWith(suffix)) {
      score = store.hosts[partial] ?? 0.0;
    }

    if (score > 0.0) {
      break;
    }
  }

  return score;
}

/**
 * Whether an unknown host looks like a URL shortener: few labels, and all of them short.
 * Known hosts and single-label hosts return false.
 */
export function looksLikeAnUnknownShortener(
  store: BadWebHostsStore,
  fqdn: string | null | undefined,
): boolean {
  let longestComponent = 0;

  if (fqdn && typeof store.hosts[fqdn] === 'undefined') {
    const components = fqdn.split('.');

    if (components.length > 1 && components.length <= urlScanner.maxShortenerComponents) {
      for (const component of components) {
        if (component.length > longestComponent) {
          longestComponent = component.length;
        }
      }
    }
  }

  return longestComponent > 0 && longestComponent <= urlScanner.longestComponentForShortener;
}

export function createBadWebHostsLookup(
  db: Knex,
): BadWebHostsLookup & LookupStore<BadWebHostsStore> {
  const store = createLookupStore<BadWebHostRow, BadWebHostsStore>(
    'bad-web-hosts',
    () =>
      db<BadWebHostRow>('bad_web_hosts').select('fqdn', 'score', {
        canBePartial: 'can_be_partial',
      }),
    buildBadWebHosts,
    EMPTY,
  );

  return {
    ...store,
    getAll: () => Object.keys(store.get().hosts),
    getScore: (fqdn) => scoreWebHost(store.get(), fqdn),
    looksLikeAnUnknownShortener: (fqdn) => looksLikeAnUnknownShortener(store.get(), fqdn),
  };
}
