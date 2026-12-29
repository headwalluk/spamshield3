/**
 * lookups/trusted-web-hosts.ts — hostnames a message may link to freely
 * (`trusted_web_hosts`).
 *
 * Ported from ss2 `src/lookups/trusted-web-hosts.js`. Consumed by the URL
 * scanner, which skips its per-URL penalty for a trusted host.
 */

import type { Knex } from 'knex';
import type { TrustedWebHostsLookup } from '../scoring/lookups.js';
import { createLookupStore, type BuiltStore, type LookupStore } from './store.js';

export interface TrustedWebHostRow {
  fqdn: string;
}

const EMPTY: string[] = [];

export function buildTrustedWebHosts(rows: readonly TrustedWebHostRow[]): BuiltStore<string[]> {
  const hosts = rows.map((row) => row.fqdn);
  return { store: hosts, count: hosts.length };
}

export function createTrustedWebHostsLookup(
  db: Knex,
): TrustedWebHostsLookup & LookupStore<string[]> {
  const store = createLookupStore<TrustedWebHostRow, string[]>(
    'trusted-web-hosts',
    () => db<TrustedWebHostRow>('trusted_web_hosts').select('fqdn'),
    buildTrustedWebHosts,
    EMPTY,
  );

  return {
    ...store,
    // ss2 returned `Object.keys(self.webHosts)` on an *array*, i.e. the string
    // indices "0", "1", "2"… rather than the hostnames. Fixed: nothing in
    // the scoring path consumed it — `isTrusted` reads the array directly — so
    // this only ever corrupted the admin listing.
    getAll: () => store.get(),
    isTrusted: (fqdn) => Boolean(fqdn) && store.get().includes(fqdn as string),
  };
}
