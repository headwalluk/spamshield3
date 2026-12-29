/**
 * db/knex-options.ts — the options every knex instance shares.
 */

import type { Knex } from 'knex';
import type { Logger } from '../logger.js';
import { knexLogTo } from './knex-log.js';

/**
 * Log through the project logger, and keep values out of error messages.
 *
 * ⚠ By default knex writes a failed query's values into the error, so a key or a message would reach the log.
 */
export function sharedKnexOptions(logger: Logger): Pick<Knex.Config, 'log' | 'compileSqlOnError'> {
  return { log: knexLogTo(logger), compileSqlOnError: false };
}
