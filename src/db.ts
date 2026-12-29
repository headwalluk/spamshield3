/**
 * db.ts — creates the knex instance (MariaDB via the mysql2 driver).
 *
 * knex is lazy: it does not open a connection until the first query, so the
 * API boots even if the database is unavailable. The `/health/db` route is what
 * actually exercises the pool.
 */

import knex, { type Knex } from 'knex';
import type { DatabaseSettings } from './config.js';
import { sharedKnexOptions } from './db/knex-options.js';
import type { Logger } from './logger.js';

/** The runtime pool's largest size. */
const MAX_POOL_CONNECTIONS = 10;

/** Create a knex instance for the given connection settings. */
export function createDatabase(settings: DatabaseSettings, logger: Logger): Knex {
  return knex({
    client: 'mysql2',
    connection: {
      host: settings.host,
      port: settings.port,
      database: settings.database,
      user: settings.user,
      password: settings.password,
    },
    pool: { min: 0, max: MAX_POOL_CONNECTIONS },
    ...sharedKnexOptions(logger),
  });
}
