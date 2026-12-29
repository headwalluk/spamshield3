/**
 * A command that fails must still release the database, or its open pool keeps the CLI running.
 */

import { Command } from 'commander';
import type { Knex } from 'knex';
import type { BadPhraseRow } from '../src/admin/rules.js';
import { registerRuleCommands } from '../src/cli/commands/rules.js';
import type { CliContext } from '../src/cli/context.js';
import { runCommandLine } from '../src/cli/run.js';
import { SILENT_LOGGER } from '../src/logger.js';
import { testConfig } from './fakes/app-options.js';

const LISTED_PHRASE: BadPhraseRow = { id: 1, language: 'en', phrase: 'we list', score: 0.5 };

/** The rule commands over a `bad_phrases` table that holds one phrase. */
function buildCli(): {
  context: CliContext;
  program: Command;
  insertedRows: unknown[];
  wasDestroyed: () => boolean;
} {
  let isDestroyed = false;
  const insertedRows: unknown[] = [];
  const badPhrases = {
    select: () => badPhrases,
    where: () => badPhrases,
    orderBy: () => Promise.resolve([LISTED_PHRASE]),
    insert: (row: unknown) => {
      insertedRows.push(row);
      return Promise.resolve([LISTED_PHRASE.id + 1]);
    },
  };
  const destroy = (): Promise<void> => {
    isDestroyed = true;
    return Promise.resolve();
  };
  const db = Object.assign(() => badPhrases, { destroy }) as unknown as Knex;
  const context: CliContext = { config: testConfig(), logger: SILENT_LOGGER, db };
  const program = new Command().exitOverride();
  registerRuleCommands(context, program);
  return { context, program, insertedRows, wasDestroyed: () => isDestroyed };
}

describe('runCommandLine', () => {
  it('releases the database when bad-phrase add is refused as already listed', async () => {
    const { context, program, insertedRows, wasDestroyed } = buildCli();
    await expect(
      runCommandLine(context, program, ['bad-phrase', 'add', 'We  list']),
    ).rejects.toThrow('Already listed as "we list" with score 0.5');
    expect(insertedRows).toEqual([]);
    expect(wasDestroyed()).toBe(true);
  });

  it('releases the database when a command succeeds without doing so itself', async () => {
    const { context, wasDestroyed } = buildCli();
    const program = new Command().exitOverride();
    program.command('quiet').action(() => undefined);
    await runCommandLine(context, program, ['quiet']);
    expect(wasDestroyed()).toBe(true);
  });
});
