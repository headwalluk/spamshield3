/**
 * ss3 asns — third-party datacenter ASNs, added to the shipped list. See `docs/datacenter-asns.md`.
 */

import type { Command } from 'commander';
import {
  clearAsnSource,
  importDatacenterAsns,
  IPVERSE_SOURCE_SLUG,
  readAsnSources,
} from '../../asns/import.js';
import { ImportRefusedError } from '../../imports/checks.js';
import type { CliContext } from '../context.js';
import { EXIT_CODES } from '../exit-codes.js';

export interface AsnImportFlags {
  dryRun?: boolean;
  force?: boolean;
}

/** Run the import, logging to the console. */
export async function runAsnImport(context: CliContext, flags: AsnImportFlags): Promise<void> {
  await importDatacenterAsns(context.db, {
    dryRun: flags.dryRun ?? false,
    force: flags.force ?? false,
    logger: { info: (message: string) => console.log(message) },
  });
}

/** Print each source. */
async function runStatus(context: CliContext): Promise<void> {
  const sources = await readAsnSources(context.db);
  if (sources.length === 0) {
    console.log('No ASNs have been imported; only the shipped list is in use.');
  }
  for (const source of sources) {
    console.log(`${source.slug}: ${source.asn_count} datacenter ASNs`);
    console.log(`  Last import: ${new Date(source.fetched_at).toISOString()}`);
  }
}

/** Remove one source. */
async function runClear(context: CliContext, slug: string): Promise<void> {
  const removedCount = await clearAsnSource(context.db, slug);
  if (removedCount === null) {
    console.error(`No imported source is called "${slug}".`);
    process.exitCode = EXIT_CODES.failure;
  } else {
    console.log(`Removed ${slug} and its ${removedCount} ASNs. The shipped list stays in use.`);
    console.log('Reload the app to apply this now. The next daily import will bring them back.');
  }
}

/** Register `ss3 asns`. */
export function registerAsnCommands(context: CliContext, program: Command): void {
  const { db } = context;
  const asns = program.command('asns').description('Imported datacenter ASNs (ipverse)');

  asns
    .command('import')
    .description('Download the datacenter ASNs and replace the stored copy')
    .option('--dry-run', 'download and check without modifying the database')
    .option('--force', 'accept an unusual number of ASNs; every other check still applies')
    .action(async (flags: AsnImportFlags) => {
      try {
        await runAsnImport(context, flags);
      } catch (error) {
        if (!(error instanceof ImportRefusedError)) {
          throw error;
        }
        console.error(error.message);
        process.exitCode = EXIT_CODES.refused;
      } finally {
        await db.destroy();
      }
    });

  asns
    .command('status')
    .description('Show each source, its size and its last import')
    .action(async () => {
      try {
        await runStatus(context);
      } finally {
        await db.destroy();
      }
    });

  asns
    .command('clear <source>')
    .description(`Remove a source and its ASNs, e.g. ${IPVERSE_SOURCE_SLUG}`)
    .action(async (slug: string) => {
      try {
        await runClear(context, slug);
      } finally {
        await db.destroy();
      }
    });
}
