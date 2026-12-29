/**
 * ss3 networks — third-party network ranges, added to the bad networks. See
 * `docs/imported-networks.md`.
 */

import type { Command } from 'commander';
import { ImportRefusedError } from '../../imports/checks.js';
import {
  clearNetworkSource,
  DROP_SOURCE,
  IMPORT_MAX_AGE_DAYS,
  importDropNetworks,
} from '../../networks/import.js';
import { readNetworkSources } from '../../networks/sources.js';
import { createConfiguredTrustedProviders } from '../../reputation/configured-providers.js';
import type { CliContext } from '../context.js';
import { EXIT_CODES } from '../exit-codes.js';

const consoleLogger = {
  info: (message: string) => console.log(message),
  warn: (message: string) => console.warn(`WARNING: ${message}`),
  error: (message: string) => console.error(`ERROR: ${message}`),
};

export interface NetworkImportFlags {
  dryRun?: boolean;
  force?: boolean;
}

/** Load the trusted providers, then import. */
export async function runNetworkImport(
  context: CliContext,
  flags: NetworkImportFlags,
): Promise<void> {
  const { config, db } = context;
  const trustedProviders = createConfiguredTrustedProviders(config, {
    ...consoleLogger,
    info: () => {},
  });
  await trustedProviders.load();

  await importDropNetworks(db, {
    dryRun: flags.dryRun ?? false,
    force: flags.force ?? false,
    providerNetworks: trustedProviders.ipv4Networks(),
    logger: consoleLogger,
  });
}

/** Print each source and whether it is in use. */
async function runStatus(context: CliContext): Promise<void> {
  const sources = await readNetworkSources(context.db);
  if (sources.length === 0) {
    console.log('No networks have been imported.');
  }
  for (const source of sources) {
    const state = Number(source.is_expired) > 0 ? 'EXPIRED, not used' : 'in use';
    console.log(`${source.slug}: ${source.network_count} ranges, ${state}`);
    console.log(`  Last import: ${new Date(source.fetched_at).toISOString()}`);
    console.log(`  Published:   ${new Date(source.published_at).toISOString()}`);
    console.log(`  Credit:      ${source.credit}. ${source.copyright}`);
    console.log(`  Terms:       ${source.terms_url}`);
  }
}

/** Remove one source, and say what else an undo needs. */
async function runClear(context: CliContext, slug: string): Promise<void> {
  const removedCount = await clearNetworkSource(context.db, slug);
  if (removedCount === null) {
    console.error(`No imported source is called "${slug}".`);
    process.exitCode = EXIT_CODES.failure;
  } else {
    console.log(`Removed ${slug} and its ${removedCount} ranges.`);
    console.log(
      'Reload the app to apply this now, and turn off the daily import or it will return.',
    );
  }
}

/** Register `ss3 networks`. */
export function registerNetworkCommands(context: CliContext, program: Command): void {
  const { db } = context;
  const networks = program.command('networks').description('Imported bad networks (Spamhaus DROP)');

  networks
    .command('import')
    .description(
      'Download the Spamhaus DROP ranges and replace the stored copy; at most once a day',
    )
    .option('--dry-run', 'download and check without modifying the database')
    .option('--force', 'accept an unusual number of ranges; every other check still applies')
    .action(async (flags: NetworkImportFlags) => {
      try {
        await runNetworkImport(context, flags);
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

  networks
    .command('status')
    .description(
      `Show each source. Ranges expire ${IMPORT_MAX_AGE_DAYS} days after the last import`,
    )
    .action(async () => {
      try {
        await runStatus(context);
      } finally {
        await db.destroy();
      }
    });

  networks
    .command('clear <source>')
    .description(`Remove a source and its ranges, e.g. ${DROP_SOURCE.slug}`)
    .action(async (slug: string) => {
      try {
        await runClear(context, slug);
      } finally {
        await db.destroy();
      }
    });
}
