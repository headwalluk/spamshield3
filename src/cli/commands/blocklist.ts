/** ss3 blocklist — the exported IP blocklist (RBL). See `docs/blocklist.md`. */

import type { Command } from 'commander';
import { importBlocklist } from '../../blocklist/import.js';
import { createBlocklist } from '../../blocklist/create.js';
import { runHousekeeping } from '../../db/housekeeping.js';
import { createConfiguredTrustedProviders } from '../../reputation/configured-providers.js';
import type { CliContext } from '../context.js';
import { EXIT_CODES } from '../exit-codes.js';
import { runAsnImport } from './asns.js';
import { runMetricsRefresh } from './metrics.js';
import { runNetworkImport } from './networks.js';

const consoleLogger = {
  info: (message: string) => console.log(message),
  warn: (message: string) => console.warn(message),
  error: (message: string) => console.error(message),
};

function timestamped(message: string): string {
  return `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${message}`;
}

async function runImport(context: CliContext, dryRun: boolean): Promise<void> {
  const { config, db } = context;
  await importBlocklist(db, {
    dryRun,
    sideloadFile: config.blocklist.sideloadFile,
    logger: consoleLogger,
  });
}

async function runCreate(context: CliContext, dryRun: boolean): Promise<void> {
  const { config, db } = context;
  // Quiet: the provider count and any exclusions still reach stderr as warnings.
  const trustedProviders = createConfiguredTrustedProviders(config, {
    ...consoleLogger,
    info: () => {},
  });
  await trustedProviders.load();

  // Without its networks, a provider's own hosts could be written to the blocklist.
  const emptyProviders = trustedProviders.emptyExtraProviders();
  if (emptyProviders.length > 0) {
    throw new Error(
      `No networks could be loaded for ${emptyProviders.join(', ')}, so its hosts might be blocked. ` +
        'The blocklist was not rebuilt, and the previous file is unchanged.',
    );
  }

  await createBlocklist(db, {
    dryRun,
    directory: config.blocklist.directory,
    getTrustedProvider: (address) => trustedProviders.getTrustedProvider(address),
    providerNames: trustedProviders.providerNames(),
    logger: consoleLogger,
  });
}

interface UpdateFlags {
  daily?: boolean;
  importOnly?: boolean;
}

/** The imports whose sources should be fetched no more than once a day. */
const DAILY_IMPORTS = [
  { name: 'bad networks', run: runNetworkImport },
  { name: 'datacenter ASNs', run: runAsnImport },
] as const;

/** Run each daily import. A failure sets the exit code, but stops neither the rest nor the RBL. */
async function runDailyImports(context: CliContext): Promise<void> {
  for (const { name, run } of DAILY_IMPORTS) {
    console.log(timestamped(`Daily import: ${name}`));
    try {
      await run(context, {});
    } catch (error) {
      console.error(timestamped(`ERROR: daily import of ${name} failed`));
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = EXIT_CODES.failure;
    }
  }
}

/** The cron pipeline: the imports, then the export, metrics and clean unless `importOnly`. */
async function runUpdate(context: CliContext, flags: UpdateFlags): Promise<void> {
  const { config, db } = context;
  if (flags.daily) {
    await runDailyImports(context);
  }
  console.log(timestamped('Importing third-party RBLs'));
  await runImport(context, false);
  if (!flags.importOnly) {
    console.log(timestamped('Building exported blocklist'));
    try {
      await runCreate(context, false);
    } catch (error) {
      // Housekeeping doesn't depend on the blocklist, so it still runs.
      console.error(timestamped('ERROR: the blocklist was not rebuilt'));
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = EXIT_CODES.failure;
    }
    console.log(timestamped('Daily event totals'));
    try {
      // Before housekeeping, which deletes old events.
      await runMetricsRefresh(context);
    } catch (error) {
      console.error(timestamped('ERROR: the daily event totals were not updated'));
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = EXIT_CODES.failure;
    }
    console.log(timestamped('Database housekeeping'));
    await runHousekeeping(
      db,
      config,
      (message) => console.log(message),
      (message) => console.warn(message),
    );
  }
  console.log(timestamped('Done'));
}

export function registerBlocklistCommands(context: CliContext, program: Command): void {
  const { config, db } = context;
  const blocklist = program.command('blocklist').description('The exported IP blocklist (RBL)');

  blocklist
    .command('import')
    .description('Download third-party RBLs and replace the imported_blocklist table')
    .option('--dry-run', 'download and report counts without modifying the database')
    .action(async (options: { dryRun?: boolean }) => {
      try {
        await runImport(context, options.dryRun ?? false);
      } finally {
        await db.destroy();
      }
    });

  blocklist
    .command('create')
    .description(`Write ${config.blocklist.directory}/ip-block-list.txt from the database`)
    .option('--dry-run', 'write to a temp file and make no database changes')
    .action(async (options: { dryRun?: boolean }) => {
      try {
        await runCreate(context, options.dryRun ?? false);
      } finally {
        await db.destroy();
      }
    });

  blocklist
    .command('update')
    .description('Run import, create, metrics refresh and db clean in order — the cron pipeline')
    .option('--daily', 'first import the once-a-day sources: bad networks and datacenter ASNs')
    .option('--import-only', 'stop after the imports: no create, no db clean')
    .action(async (flags: UpdateFlags) => {
      try {
        await runUpdate(context, flags);
      } finally {
        await db.destroy();
      }
    });
}
