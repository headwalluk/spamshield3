/**
 * db/migration-state.ts — decides whether `ss3 db migrate` may run, and records the baseline
 * that adopts a raw ss2 clone into knex's migration history.
 *
 * See `docs/parity.md` (*Adopting a Spam Shield 2 database*).
 */

import type { Knex } from 'knex';

/** The migration a raw ss2 clone already embodies, recorded by `ss3 db baseline`. */
export const BASELINE_MIGRATION = '001_initial_schema.ts';

/** knex's history table, as named in `src/config/knexfile.ts`. */
export const MIGRATIONS_TABLE = 'knex_migrations';

/** Every table `001_initial_schema` creates. Pinned against the migration source by a test. */
export const INITIAL_SCHEMA_TABLES = [
  'api_call_log',
  'api_call_types',
  'api_keys',
  'bad_fields',
  'bad_networks',
  'bad_opening_phrases',
  'bad_phrases',
  'bad_web_hosts',
  'bad_whole_messages',
  'bad_words',
  'countries',
  'imported_blocklist',
  'ip_always_allow',
  'ip_always_block',
  'ip_log',
  'licences',
  'recent_messages',
  'regex_tests',
  'salutations',
  'trusted_web_hosts',
] as const;

/** What the database looks like, read without changing anything. */
export interface DatabaseSnapshot {
  tableNames: readonly string[];
  /** Rows in `knex_migrations`; 0 when the table is absent. */
  recordedMigrationCount: number;
}

/**
 * - `empty`: no schema tables and no history; `migrate` builds everything.
 * - `managed`: knex has a history; `migrate` runs whatever is pending.
 * - `raw-clone`: every 001 table exists but there is no history; `baseline` first.
 * - `partial`: some 001 tables exist with no history; neither command may run.
 */
export type MigrationState = 'empty' | 'managed' | 'raw-clone' | 'partial';

export interface MigrationAssessment {
  state: MigrationState;
  missingTables: string[];
}

/** Classify a snapshot into one of the four migration states. */
export function assessMigrationState(snapshot: DatabaseSnapshot): MigrationAssessment {
  const present = new Set(snapshot.tableNames);
  const missingTables = INITIAL_SCHEMA_TABLES.filter((tableName) => !present.has(tableName));
  const presentCount = INITIAL_SCHEMA_TABLES.length - missingTables.length;

  let state: MigrationState;
  if (snapshot.recordedMigrationCount > 0) {
    state = 'managed';
  } else if (presentCount === 0) {
    state = 'empty';
  } else if (missingTables.length === 0) {
    state = 'raw-clone';
  } else {
    state = 'partial';
  }

  return { state, missingTables };
}

/** The reason `ss3 db migrate` must not run in this state, or null when it may. */
export function migrateRefusal(assessment: MigrationAssessment): string | null {
  let refusal: string | null = null;

  if (assessment.state === 'raw-clone') {
    refusal =
      'This database already has the schema but no migration history (a raw ss2 clone). ' +
      "Running migrations would try to create tables that exist. Run 'ss3 db baseline' first.";
  } else if (assessment.state === 'partial') {
    refusal =
      'This database has some schema tables but no migration history, and is missing: ' +
      `${assessment.missingTables.join(', ')}. Refusing to migrate or baseline it.`;
  }

  return refusal;
}

/** The reason `ss3 db baseline` must not run in this state, or null when it may. */
export function baselineRefusal(assessment: MigrationAssessment): string | null {
  let refusal: string | null = null;

  if (assessment.state === 'managed') {
    refusal = 'This database already has a migration history; there is nothing to baseline.';
  } else if (assessment.state === 'empty') {
    refusal = "This database has no schema tables. Run 'ss3 db migrate' to build it instead.";
  } else if (assessment.state === 'partial') {
    refusal = migrateRefusal(assessment);
  }

  return refusal;
}

/** Read the table list and the size of knex's history, without writing anything. */
export async function inspectDatabase(connection: Knex): Promise<DatabaseSnapshot> {
  const tableRows = (await connection('information_schema.tables')
    .where('table_schema', connection.raw('DATABASE()'))
    .select({ tableName: 'table_name' })) as { tableName: string }[];
  const tableNames = tableRows.map((row) => row.tableName);

  let recordedMigrationCount = 0;
  if (tableNames.includes(MIGRATIONS_TABLE)) {
    const countRow = (await connection(MIGRATIONS_TABLE).count({ total: '*' }).first()) as
      { total: number | string } | undefined;
    recordedMigrationCount = Number(countRow?.total ?? 0);
  }

  return { tableNames, recordedMigrationCount };
}

/**
 * Record the baseline migration as applied in batch 1.
 *
 * `migrate.list()` creates knex's history and lock tables when they are absent. The state is
 * re-read inside the transaction so two concurrent runs cannot both insert.
 */
export async function recordBaseline(migrator: Knex): Promise<void> {
  await migrator.migrate.list();

  await migrator.transaction(async (transaction) => {
    // Locks the (empty) history table's range before the count is read.
    await transaction(MIGRATIONS_TABLE).forUpdate().select('id');

    const assessment = assessMigrationState(await inspectDatabase(transaction));
    const refusal = baselineRefusal(assessment);
    if (refusal) {
      throw new Error(refusal);
    }

    await transaction(MIGRATIONS_TABLE).insert({
      name: BASELINE_MIGRATION,
      batch: 1,
      migration_time: transaction.fn.now(),
    });
  });
}
