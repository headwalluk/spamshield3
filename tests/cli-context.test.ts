/**
 * CLI commands are handed the context's database when run through commander, whose `any`-typed
 * arguments hide a missing one from the type checker.
 */

import { Command } from 'commander';
import type { Knex } from 'knex';
import { registerAllowListCommands } from '../src/cli/commands/allow-list.js';
import { registerMessageCommands } from '../src/cli/commands/messages.js';
import type { CliContext } from '../src/cli/context.js';
import { SILENT_LOGGER } from '../src/logger.js';
import { testConfig } from './fakes/app-options.js';

const DATABASE_REACHED = 'the context database was queried';

/** Register both command groups over a database that throws a known error when queried. */
function buildProgram(): { program: Command; wasDestroyed: () => boolean } {
  let isDestroyed = false;
  const query = (): never => {
    throw new Error(DATABASE_REACHED);
  };
  const destroy = (): Promise<void> => {
    isDestroyed = true;
    return Promise.resolve();
  };
  const db = Object.assign(query, { destroy, raw: query, select: query }) as unknown as Knex;
  const context: CliContext = { config: testConfig(), logger: SILENT_LOGGER, db };
  const program = new Command().exitOverride();
  registerAllowListCommands(context, program);
  registerMessageCommands(context, program);
  return { program, wasDestroyed: () => isDestroyed };
}

describe('commands reach the context database', () => {
  it.each([
    ['allow-list show', ['allow-list', 'show', '203.0.113.7']],
    ['allow-list groups', ['allow-list', 'groups']],
    ['allow-list remove', ['allow-list', 'remove', '203.0.113.7']],
    ['allow-list remove-group', ['allow-list', 'remove-group', 'general']],
  ])('%s, and releases it afterwards', async (unusedLabel, commandLine) => {
    const { program, wasDestroyed } = buildProgram();
    await expect(program.parseAsync(commandLine, { from: 'user' })).rejects.toThrow(
      DATABASE_REACHED,
    );
    expect(wasDestroyed()).toBe(true);
  });

  it('messages list', async () => {
    const { program } = buildProgram();
    await expect(program.parseAsync(['messages', 'list'], { from: 'user' })).rejects.toThrow(
      DATABASE_REACHED,
    );
  });
});
