/**
 * cli/context.ts — what every ss3 command is handed: the settings and the database.
 */

import type { Knex } from 'knex';
import type { Config } from '../config.js';
import type { Logger } from '../logger.js';

/** Built once by `cli/index.ts` and passed to each command's register function. */
export interface CliContext {
  config: Config;
  /** Writes to stderr only, so stdout holds nothing but a command's output. */
  logger: Logger;
  /** Lazy: nothing connects until a command queries it. `runCommandLine` destroys it when the command ends. */
  db: Knex;
}
