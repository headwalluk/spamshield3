/**
 * cli/run.ts — runs the command named on the command line and releases the database after it.
 */

import type { Command } from 'commander';
import type { CliContext } from './context.js';

/** Run a command, closing the pool even when it fails: an open pool keeps the process alive. */
export async function runCommandLine(
  context: CliContext,
  program: Command,
  commandLine: readonly string[],
): Promise<void> {
  try {
    await program.parseAsync(commandLine, { from: 'user' });
  } finally {
    // Safe after a command that has already destroyed it.
    await context.db.destroy();
  }
}
