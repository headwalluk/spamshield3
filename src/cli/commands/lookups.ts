/**
 * ss3 lookups — inspect the rule lists held in memory.
 *
 * `load` does what the server does at start-up, so a count of 0 here is 0 there too. Writes nothing.
 */

import type { Command } from 'commander';
import { createLookupRegistry, RELOAD_MINUTES } from '../../lookups/index.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

/** A console logger — the CLI is the one place where reload chatter is wanted. */
const cliLogger = {
  info: () => {},
  warn: (message: string) => console.warn(message),
  error: (message: string) => console.error(message),
};

async function runLoad(context: CliContext): Promise<void> {
  const { db } = context;
  const registry = createLookupRegistry(db, { logger: cliLogger });

  const startedAt = Date.now();
  const results = await registry.loadAll();
  const elapsedMs = Date.now() - startedAt;

  const table = new Table({ head: ['Lookup', 'Rules', 'Reload'] });

  for (const result of results) {
    const minutes = RELOAD_MINUTES[result.name];
    table.push([
      result.name,
      result.count.toLocaleString(),
      minutes === undefined ? 'static' : `${minutes}m`,
    ]);
  }

  console.log(table.toString());
  console.log(
    `Loaded ${results.length} lookups, ${results
      .reduce((total, result) => total + result.count, 0)
      .toLocaleString()} rules, in ${elapsedMs}ms`,
  );

  await db.destroy();
}

async function runShow(context: CliContext, name: string): Promise<void> {
  const { db } = context;
  const registry = createLookupRegistry(db, { logger: cliLogger });
  const lookup = registry.reloadables.find((candidate) => candidate.name === name);

  if (!lookup) {
    const names = registry.reloadables.map((candidate) => candidate.name).join(', ');
    throw new Error(`Unknown lookup "${name}". Try one of: ${names}`);
  }

  await lookup.reload();

  // Every lookup is also a store, so the raw shape is what gets printed —
  // deliberately unformatted, since the point is to see what the classifiers
  // will actually read.
  console.dir((lookup as unknown as { get: () => unknown }).get(), {
    depth: null,
    maxArrayLength: null,
  });

  await db.destroy();
}

export function registerLookupCommands(context: CliContext, program: Command): void {
  const lookupsCmd = program.command('lookups').description('In-RAM rule lookups');

  lookupsCmd
    .command('load')
    .description('Populate every lookup from the database and report the counts')
    .action(async () => {
      await runLoad(context);
    });

  lookupsCmd
    .command('show <name>')
    .description('Load one lookup and dump its in-RAM contents')
    .action(async (name: string) => {
      await runShow(context, name);
    });
}
