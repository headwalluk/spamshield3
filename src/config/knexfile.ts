/**
 * knexfile.ts — the knex config `ss3 db migrate` and friends run migrations with.
 *
 * Separate from `src/db.ts` (the runtime pool) because migrations need their own paths and a
 * longer connect timeout. `loadExtensions` names `.ts` so migrations load under tsx.
 */

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { Knex } from 'knex';
import type { DatabaseSettings } from '../config.js';
import { sharedKnexOptions } from '../db/knex-options.js';
import type { Logger } from '../logger.js';

const here = dirname(fileURLToPath(import.meta.url));

/** Migration DDL is slow on the hot tables; the driver waits this long to connect. */
const MIGRATION_CONNECT_TIMEOUT_MS = 30_000;

/** The migration pool's largest size. */
const MAX_MIGRATION_POOL_CONNECTIONS = 5;

/** The knex config for running migrations against the given database. */
export function createMigrationConfig(settings: DatabaseSettings, logger: Logger): Knex.Config {
  return {
    client: 'mysql2',
    connection: {
      host: settings.host,
      port: settings.port,
      database: settings.database,
      user: settings.user,
      password: settings.password,
      connectTimeout: MIGRATION_CONNECT_TIMEOUT_MS,
    },
    pool: { min: 0, max: MAX_MIGRATION_POOL_CONNECTIONS },
    ...sharedKnexOptions(logger),
    migrations: {
      directory: resolve(here, '..', 'db', 'migrations'),
      tableName: 'knex_migrations',
      extension: 'ts',
      loadExtensions: ['.ts'],
    },
    seeds: {
      directory: resolve(here, '..', 'db', 'seeds'),
      loadExtensions: ['.ts'],
    },
  };
}
