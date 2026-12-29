/**
 * db/knex-log.ts — sends knex's own messages through the project logger.
 */

import type { Knex } from 'knex';
import type { Logger } from '../logger.js';

/** How knex begins the message it logs just before throwing the same connection error. */
const RETHROWN_PREFIX = 'Acquire connection error:';

/** The `log` option for a knex instance. */
export function knexLogTo(logger: Logger): Knex.Logger {
  return {
    debug: (message: unknown) => logger.debug(String(message)),
    warn: (message: unknown) => {
      const text = String(message);
      // The caller receives this error and reports it, so here it is only a duplicate.
      if (text.startsWith(RETHROWN_PREFIX)) {
        logger.debug(text);
      } else {
        logger.warn(text);
      }
    },
    error: (message: unknown) => logger.error(String(message)),
    deprecate: (message: unknown) => logger.warn(String(message)),
  };
}
