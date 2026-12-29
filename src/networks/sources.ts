/**
 * networks/sources.ts — the imported sources and whether each is recent enough to use.
 */

import type { Knex } from 'knex';
import { IMPORT_MAX_AGE_DAYS } from './import.js';

export interface NetworkSourceRow {
  slug: string;
  credit: string;
  copyright: string;
  terms_url: string;
  published_at: Date;
  fetched_at: Date;
  network_count: number;
  /** 1 once `IMPORT_MAX_AGE_DAYS` have passed since the last successful import. */
  is_expired: number;
}

/** Every source. Its age is judged by the database's clock, which also wrote `fetched_at`. */
export async function readNetworkSources(db: Knex): Promise<NetworkSourceRow[]> {
  return (await db('network_sources').select(
    'slug',
    'credit',
    'copyright',
    'terms_url',
    'published_at',
    'fetched_at',
    'network_count',
    db.raw('fetched_at < NOW() - INTERVAL ? DAY AS is_expired', [IMPORT_MAX_AGE_DAYS]),
  )) as NetworkSourceRow[];
}
