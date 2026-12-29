/**
 * cli/index.ts — the `ss3` entry point: load the settings and run the command named (`./bin/ss3`).
 */

import { loadConfigFromEnvironment } from '../config.js';
import { createDatabase } from '../db.js';
import { createLogger } from '../logger.js';
import type { CliContext } from './context.js';
import { EXIT_CODES, exitCodeForError } from './exit-codes.js';
import { buildProgram } from './program.js';
import { runCommandLine } from './run.js';

/** Load the settings, build the program and run the command named on the command line. */
async function main(): Promise<void> {
  const { config, warnings } = loadConfigFromEnvironment();
  for (const warning of warnings) {
    console.error(`warning: ${warning}`);
  }
  const logger = createLogger({ level: config.logLevel, tag: 'ss3', stderrOnly: true });
  const context: CliContext = { config, logger, db: createDatabase(config.db, logger) };
  await runCommandLine(context, buildProgram(context), process.argv.slice(2));
}

process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') {
    throw error;
  }
  // Nothing more can be delivered, so there is no queued output to lose.
  process.exit(EXIT_CODES.outputClosed);
});

main().catch((error: unknown) => {
  process.exitCode = exitCodeForError(error);
});
