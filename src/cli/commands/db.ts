/**
 * ss3 db — database administration.
 *
 * The database password is passed to `mysql` and `mysqldump` in `MYSQL_PWD`, not as an argument, so it
 * never appears in the process list.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { constants } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import knex from 'knex';
import { createMigrationConfig } from '../../config/knexfile.js';
import { dumpToFile, loadFromFile } from '../../db/dump.js';
import { importSs2Rules } from '../../db/import-ss2-rules.js';
import { runHousekeeping } from '../../db/housekeeping.js';
import { exitCodeForChild } from '../exit-codes.js';
import {
  BASELINE_MIGRATION,
  MIGRATIONS_TABLE,
  assessMigrationState,
  baselineRefusal,
  inspectDatabase,
  migrateRefusal,
  recordBaseline,
} from '../../db/migration-state.js';
import { connectSs2 } from '../../parity/corpus.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

const READ_ONLY_STATEMENTS = new Set(['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN']);

/** The leading SQL keyword (upper-cased), ignoring leading whitespace/comments. */
function firstKeyword(sql: string): string {
  const cleaned = sql.replace(/^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)+/, '');
  const match = cleaned.match(/^([a-zA-Z]+)/);
  return match ? match[1]!.toUpperCase() : '';
}

/** Connection flags shared by the mysql/mysqldump child processes. */
function mysqlArgs(context: CliContext): string[] {
  const { config } = context;
  return ['-h', config.db.host, '-P', String(config.db.port), '-u', config.db.user];
}

/** For a backup directory this command creates. One that exists keeps its mode. */
const BACKUP_DIRECTORY_MODE = 0o700;

/** Environment for mysql/mysqldump children — password via MYSQL_PWD, not argv. */
function mysqlEnv(context: CliContext): NodeJS.ProcessEnv {
  const { config } = context;
  // eslint-disable-next-line no-restricted-properties -- the child inherits the environment; no setting is read
  return { ...process.env, MYSQL_PWD: config.db.password };
}

function humanSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** Local timestamp `YYYY-MM-DD-HH-MM-SS`, matching the house `date` format. */
function timestamp(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (Buffer.isBuffer(value)) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

async function runQuery(context: CliContext, sql: string, force: boolean): Promise<void> {
  const { db } = context;
  const keyword = firstKeyword(sql);
  if (!force && !READ_ONLY_STATEMENTS.has(keyword)) {
    throw new Error(
      `Refusing to run non-read-only statement (${keyword || 'unknown'}) without --force`,
    );
  }
  try {
    const result: unknown = await db.raw(sql);
    const rows = Array.isArray(result) ? result[0] : result;
    if (Array.isArray(rows) && rows.length > 0 && typeof rows[0] === 'object') {
      const columns = Object.keys(rows[0] as Record<string, unknown>);
      const table = new Table({ head: columns });
      for (const row of rows as Record<string, unknown>[]) {
        table.push(columns.map((column) => formatValue(row[column])));
      }
      console.log(table.toString());
      console.log(`${rows.length} row(s)`);
    } else if (Array.isArray(rows)) {
      console.log('0 rows');
    } else {
      console.log(JSON.stringify(rows));
    }
  } finally {
    await db.destroy();
  }
}

async function runBackup(context: CliContext): Promise<void> {
  const { config } = context;
  mkdirSync(config.backupDir, { recursive: true, mode: BACKUP_DIRECTORY_MODE });
  const file = join(config.backupDir, `${config.db.database}-${timestamp()}.sql.gz`);

  console.log(`Backing up '${config.db.database}' (${config.db.host}:${config.db.port})...`);
  await dumpToFile(
    {
      program: 'mysqldump',
      args: [
        ...mysqlArgs(context),
        '--add-drop-table',
        '--no-create-db',
        '--routines',
        '--triggers',
        config.db.database,
      ],
      env: mysqlEnv(context),
    },
    file,
  );

  const latest = join(config.backupDir, 'latest.sql.gz');
  rmSync(latest, { force: true });
  symlinkSync(basename(file), latest);

  console.log(`Backup complete: ${file} (${humanSize(statSync(file).size)})`);
}

async function runRestore(context: CliContext, file: string, skipConfirm: boolean): Promise<void> {
  const { config } = context;
  const abs = resolve(file);
  if (!existsSync(abs)) throw new Error(`File not found: ${abs}`);

  if (!skipConfirm) {
    const ok = await confirm(
      `This will DROP and recreate all tables in '${config.db.database}'. Continue? (y/N) `,
    );
    if (!ok) {
      console.log('Restore cancelled.');
      return;
    }
  }

  console.log(`Restoring '${config.db.database}' from ${abs}...`);
  await loadFromFile(
    {
      program: 'mysql',
      args: [...mysqlArgs(context), config.db.database],
      env: mysqlEnv(context),
    },
    abs,
  );
  console.log(`Restore complete: ${config.db.database} loaded from ${abs}`);
}

function listBackups(context: CliContext): void {
  const { backupDir } = context.config;
  if (!existsSync(backupDir)) {
    console.log(`No backups (${backupDir} does not exist).`);
    return;
  }
  const files = readdirSync(backupDir)
    .filter((fileName) => fileName.endsWith('.sql.gz') && fileName !== 'latest.sql.gz')
    .sort()
    .reverse();
  if (files.length === 0) {
    console.log(`No backups in ${backupDir}.`);
    return;
  }
  const table = new Table({ head: ['Filename', 'Size'] });
  let total = 0;
  for (const fileName of files) {
    const size = statSync(join(backupDir, fileName)).size;
    total += size;
    table.push([fileName, humanSize(size)]);
  }
  console.log(table.toString());
  console.log(`${files.length} backup(s), ${humanSize(total)} in ${backupDir}`);
}

async function runImportSs2Rules(context: CliContext, skipConfirm: boolean): Promise<void> {
  const { config } = context;
  if (!skipConfirm) {
    const ok = await confirm(
      `This replaces all rule data in '${config.db.database}' with ss2's. Continue? (y/N) `,
    );
    if (!ok) {
      console.log('Import cancelled.');
      return;
    }
  }

  const source = connectSs2(config.ss2Db, context.logger);
  const target = knex(createMigrationConfig(config.db, context.logger));
  const table = new Table({ head: ['Table', 'Source rows', 'Imported'] });

  try {
    const results = await importSs2Rules(source, target, (result) => {
      table.push([result.table, String(result.sourceRows), String(result.importedRows)]);
    });

    console.log(table.toString());

    const short = results.filter((result) => result.sourceRows !== result.importedRows);
    if (short.length > 0) {
      throw new Error(
        `Row-count mismatch after import: ${short.map((result) => result.table).join(', ')}`,
      );
    }
    const total = results.reduce((sum, result) => sum + result.importedRows, 0);
    console.log(`Imported ${total} rule row(s) across ${results.length} table(s).`);
    console.log('No personal data was copied — see src/db/import-ss2-rules.ts for the exclusions.');
  } finally {
    await source.destroy();
    await target.destroy();
  }
}

/** Run `action` against a migration-configured knex handle, always closing it. */
async function withMigrator<T>(
  context: CliContext,
  action: (migrator: ReturnType<typeof knex>) => Promise<T>,
): Promise<T> {
  const migrator = knex(createMigrationConfig(context.config.db, context.logger));
  try {
    return await action(migrator);
  } finally {
    await migrator.destroy();
  }
}

async function runMigrate(context: CliContext): Promise<void> {
  const { config } = context;
  await withMigrator(context, async (migrator) => {
    const refusal = migrateRefusal(assessMigrationState(await inspectDatabase(migrator)));
    if (refusal) {
      throw new Error(refusal);
    }

    console.log(`Migrating '${config.db.database}' (${config.db.host}:${config.db.port})...`);
    const [batch, applied] = (await migrator.migrate.latest()) as [number, string[]];

    if (applied.length === 0) {
      console.log('Already up to date — no pending migrations.');
      return;
    }
    console.log(`Batch ${batch}: applied ${applied.length} migration(s)`);
    for (const name of applied) console.log(`  ✓ ${name}`);
  });
}

/** Names of the migrations a rollback would revert: the last batch, or every batch. */
async function migrationsToRevert(
  migrator: ReturnType<typeof knex>,
  all: boolean,
): Promise<string[]> {
  let names: string[] = [];
  const snapshot = await inspectDatabase(migrator);

  if (snapshot.tableNames.includes(MIGRATIONS_TABLE)) {
    const query = migrator(MIGRATIONS_TABLE).select('name');
    if (!all) {
      void query.where('batch', migrator(MIGRATIONS_TABLE).max('batch'));
    }
    const rows = (await query) as { name: string }[];
    names = rows.map((row) => row.name);
  }

  return names;
}

async function runRollback(context: CliContext, all: boolean): Promise<void> {
  await withMigrator(context, async (migrator) => {
    // 001's down() drops every table, which on a baselined clone means the production data.
    if ((await migrationsToRevert(migrator, all)).includes(BASELINE_MIGRATION)) {
      throw new Error(
        `Refusing to roll back ${BASELINE_MIGRATION}: it drops every table. ` +
          "To rebuild from scratch, take a backup and use 'ss3 db restore', or drop the database by hand.",
      );
    }

    const [batch, reverted] = (await migrator.migrate.rollback(undefined, all)) as [
      number,
      string[],
    ];

    if (reverted.length === 0) {
      console.log('Nothing to roll back.');
      return;
    }
    console.log(`Rolled back batch ${batch} — ${reverted.length} migration(s)`);
    for (const name of reverted) console.log(`  ✗ ${name}`);
  });
}

async function runBaseline(context: CliContext, skipConfirm: boolean): Promise<void> {
  const { config } = context;
  await withMigrator(context, async (migrator) => {
    const refusal = baselineRefusal(assessMigrationState(await inspectDatabase(migrator)));
    if (refusal) {
      throw new Error(refusal);
    }

    console.log(
      `'${config.db.database}' has every table ${BASELINE_MIGRATION} creates and no migration history.`,
    );
    if (!skipConfirm) {
      const isConfirmed = await confirm(
        `Record ${BASELINE_MIGRATION} as applied (batch 1)? (y/N) `,
      );
      if (!isConfirmed) {
        console.log('Baseline cancelled.');
        return;
      }
    }

    await recordBaseline(migrator);
    console.log(
      `Baseline recorded: ${BASELINE_MIGRATION} is applied. 'ss3 db migrate' now runs later migrations.`,
    );
  });
}

async function runMigrationStatus(context: CliContext): Promise<void> {
  await withMigrator(context, async (migrator) => {
    const assessment = assessMigrationState(await inspectDatabase(migrator));
    const [applied, pending] = (await migrator.migrate.list()) as [
      { name: string }[],
      { file: string }[],
    ];

    const table = new Table({ head: ['Migration', 'State'] });
    for (const row of applied) table.push([row.name, 'applied']);
    for (const row of pending) table.push([row.file, 'pending']);

    if (applied.length + pending.length === 0) {
      console.log('No migrations found.');
      return;
    }
    console.log(table.toString());
    console.log(`${applied.length} applied, ${pending.length} pending`);

    const refusal = migrateRefusal(assessment);
    if (refusal) {
      console.log(`⚠ ${refusal}`);
    }
  });
}

export function registerDbCommands(context: CliContext, program: Command): void {
  const { config, db } = context;
  const dbCmd = program.command('db').description('Database administration');

  dbCmd
    .command('query <sql>')
    .description('Run a SQL statement (read-only unless --force)')
    .option('-f, --force', 'allow write / DDL statements')
    .action(async (sql: string, opts: { force?: boolean }) => {
      await runQuery(context, sql, opts.force ?? false);
    });

  dbCmd
    .command('backup')
    .description('Create a gzipped mysqldump backup into var/backups')
    .action(async () => {
      await runBackup(context);
    });

  dbCmd
    .command('restore <file>')
    .description('Restore the database from a .sql.gz backup (DROPS existing tables)')
    .option('-y, --yes', 'skip the confirmation prompt')
    .action(async (file: string, opts: { yes?: boolean }) => {
      await runRestore(context, file, opts.yes ?? false);
    });

  dbCmd
    .command('list')
    .description('List available backups')
    .action(() => {
      listBackups(context);
    });

  dbCmd
    .command('import-ss2-rules')
    .description('Copy the rule tables from the frozen ss2 clone into ss3')
    .option('-y, --yes', 'skip the confirmation prompt')
    .action(async (opts: { yes?: boolean }) => {
      await runImportSs2Rules(context, opts.yes ?? false);
    });

  dbCmd
    .command('migrate')
    .description('Run all pending knex migrations')
    .action(async () => {
      await runMigrate(context);
    });

  dbCmd
    .command('baseline')
    .description(`Adopt a raw ss2 clone: record ${BASELINE_MIGRATION} as applied`)
    .option('-y, --yes', 'skip the confirmation prompt')
    .action(async (opts: { yes?: boolean }) => {
      await runBaseline(context, opts.yes ?? false);
    });

  dbCmd
    .command('rollback')
    .description('Roll back the last migration batch')
    .option('-a, --all', 'roll back every batch, not just the last')
    .action(async (opts: { all?: boolean }) => {
      await runRollback(context, opts.all ?? false);
    });

  dbCmd
    .command('status')
    .description('Show applied and pending migrations')
    .action(async () => {
      await runMigrationStatus(context);
    });

  dbCmd
    .command('clean')
    .description(
      'Purge rows past their retention window (SS3_RETAIN_*_DAYS), then scrub classifications past SS3_CLASSIFICATION_RAW_RETENTION_DAYS',
    )
    .action(async () => {
      try {
        await runHousekeeping(
          db,
          config,
          (message) => console.log(message),
          (message) => console.warn(message),
        );
      } finally {
        await db.destroy();
      }
    });

  dbCmd
    .command('shell')
    .description('Open an interactive mysql shell (extra args are passed through)')
    .allowUnknownOption(true)
    .argument('[args...]', 'extra arguments passed to the mysql client')
    .action(async (args: string[]) => {
      const child = spawn('mysql', [...mysqlArgs(context), config.db.database, ...args], {
        stdio: 'inherit',
        env: mysqlEnv(context),
      });
      try {
        const [code, signal] = (await once(child, 'close')) as [
          number | null,
          NodeJS.Signals | null,
        ];
        process.exitCode = exitCodeForChild(
          code,
          signal === null ? undefined : constants.signals[signal],
        );
      } finally {
        await db.destroy();
      }
    });
}
