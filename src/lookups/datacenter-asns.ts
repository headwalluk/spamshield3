/**
 * lookups/datacenter-asns.ts — hosting / cloud ASNs, from which IP reputation derives `isDataCenter`.
 *
 * The shipped list (`src/data/datacenter-asns.json`) is read once, at construction. Each reload
 * adds the current `imported_asns` rows to it. See `docs/datacenter-asns.md`.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { Knex } from 'knex';
import type { DatacenterAsnsLookup } from '../scoring/lookups.js';
import type { LookupStore } from './store.js';

const here = dirname(fileURLToPath(import.meta.url));

/** Resolved from this module, so it works from `src/` and from `dist/`, where the build copies it. */
const DATA_FILE = resolve(here, '..', 'data', 'datacenter-asns.json');

interface AsnEntry {
  asn?: unknown;
  name?: unknown;
}

/** Entries without an integer `asn` are skipped, as in ss2. */
export function buildDatacenterAsns(parsed: { asns?: unknown }): Set<number> {
  const asns = new Set<number>();

  if (Array.isArray(parsed.asns)) {
    for (const entry of parsed.asns as AsnEntry[]) {
      if (entry && Number.isInteger(entry.asn)) {
        asns.add(entry.asn as number);
      }
    }
  }

  return asns;
}

/** The shipped and imported ASNs. Holds the shipped list before the first reload. */
export function createDatacenterAsnsLookup(
  db: Knex,
  dataFile: string = DATA_FILE,
): DatacenterAsnsLookup & LookupStore<Set<number>> {
  const shippedAsns = buildDatacenterAsns(
    JSON.parse(readFileSync(dataFile, 'utf8')) as { asns?: unknown },
  );
  let asns = shippedAsns;

  return {
    name: 'datacenter-asns',
    get: () => asns,
    size: () => asns.size,
    reload: async () => {
      const rows = (await db('imported_asns').select('asn')) as Array<{ asn: number }>;
      asns = new Set([...shippedAsns, ...rows.map((row) => Number(row.asn))]);
      return asns.size;
    },
    getAll: () => Array.from(asns),
    includes: (asn) => typeof asn === 'number' && asns.has(asn),
  };
}
