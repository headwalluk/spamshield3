/**
 * ss3 allow-list — view and prune the IP always-allow list.
 *
 * Entries are per licence. Without `--licence` the read commands cover every licence, and a removal
 * is refused if it would touch more than one.
 */

import type { Command } from 'commander';
import {
  findAllowListEntries,
  listAllowListGroups,
  parseLicenceId,
  removeAllowListAddress,
  removeAllowListGroup,
} from '../../admin/allow-list.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

/** Format a DATETIME as local `YYYY-MM-DD HH:MM`, the wall time it was stored as. */
function formatDateTime(value: Date | null): string {
  if (!value) {
    return 'never';
  }
  const pad = (part: number): string => String(part).padStart(2, '0');
  return (
    `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ` +
    `${pad(value.getHours())}:${pad(value.getMinutes())}`
  );
}

async function runShow(
  context: CliContext,
  addressText: string,
  options: { licence?: string },
): Promise<void> {
  const { db } = context;
  const entries = await findAllowListEntries(db, addressText, parseLicenceId(options.licence));

  if (entries.length === 0) {
    console.log(`${addressText.trim()}: not on the allow-list`);
    return;
  }

  const table = new Table({ head: ['Licence', 'Group', 'Added', 'Expires', 'Country'] });
  for (const entry of entries) {
    table.push([
      entry.licence_title ? `${entry.licence_id} (${entry.licence_title})` : entry.licence_id,
      entry.group,
      formatDateTime(entry.added_when),
      formatDateTime(entry.expires_when),
      entry.country ?? '—',
    ]);
  }
  console.log(table.toString());
}

async function runGroups(context: CliContext, options: { licence?: string }): Promise<void> {
  const { db } = context;
  const rows = await listAllowListGroups(db, parseLicenceId(options.licence));

  if (rows.length === 0) {
    console.log('The allow-list is empty');
    return;
  }

  const table = new Table({ head: ['Licence', 'Group', 'IPs'] });
  let totalAddresses = 0;
  for (const row of rows) {
    table.push([row.licence_id, row.group, row.total]);
    totalAddresses += row.total;
  }
  console.log(table.toString());
  console.log(`${rows.length} groups, ${totalAddresses} addresses`);
}

async function runRemove(
  context: CliContext,
  addressText: string,
  options: { licence?: string },
): Promise<void> {
  const { db } = context;
  await removeAllowListAddress(db, addressText, parseLicenceId(options.licence));
  console.log(`Removed ${addressText.trim()}. Live on the next lookup.`);
}

async function runRemoveGroup(
  context: CliContext,
  groupText: string,
  options: { licence?: string },
): Promise<void> {
  const { db } = context;
  const removed = await removeAllowListGroup(db, groupText, parseLicenceId(options.licence));
  console.log(
    `Removed group "${groupText.trim()}" (${removed} addresses). Live on the next lookup.`,
  );
}

/** Bind a command action to the context, always releasing the connection pool. */
function withDb<Arguments extends unknown[]>(
  context: CliContext,
  action: (context: CliContext, ...actionArguments: Arguments) => Promise<void>,
): (...actionArguments: Arguments) => Promise<void> {
  const { db } = context;
  return async (...actionArguments: Arguments) => {
    try {
      await action(context, ...actionArguments);
    } finally {
      await db.destroy();
    }
  };
}

export function registerAllowListCommands(context: CliContext, program: Command): void {
  const allowList = program.command('allow-list').description('View and prune the IP allow-list');
  const licenceOption = '--licence <id>';

  allowList
    .command('show <ip>')
    .description('Show which allow-list group(s) an address is in')
    .option(licenceOption, 'only this licence')
    .action(withDb(context, runShow));

  allowList
    .command('groups')
    .description('List allow-list groups and their address counts')
    .option(licenceOption, 'only this licence')
    .action(withDb(context, runGroups));

  allowList
    .command('remove <ip>')
    .description('Remove an address from the allow-list')
    .option(licenceOption, 'the licence to remove it from, if it is on more than one')
    .action(withDb(context, runRemove));

  allowList
    .command('remove-group <group>')
    .description('Remove every address in an allow-list group (quote names with spaces)')
    .option(licenceOption, 'the licence to remove it from, if it is on more than one')
    .action(withDb(context, runRemoveGroup));
}
