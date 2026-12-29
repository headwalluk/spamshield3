/**
 * The migrate/baseline guard for raw ss2 clones.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  BASELINE_MIGRATION,
  INITIAL_SCHEMA_TABLES,
  MIGRATIONS_TABLE,
  assessMigrationState,
  baselineRefusal,
  migrateRefusal,
} from '../src/db/migration-state.js';

const here = dirname(fileURLToPath(import.meta.url));
const baselineSource = readFileSync(
  resolve(here, '..', 'src', 'db', 'migrations', BASELINE_MIGRATION),
  'utf8',
);

const ALL_TABLES = [...INITIAL_SCHEMA_TABLES];

describe('INITIAL_SCHEMA_TABLES', () => {
  it('lists exactly the tables the baseline migration creates', () => {
    const createdTables = [...baselineSource.matchAll(/createTable\('([a-z_]+)'/g)].map(
      (match) => match[1],
    );
    expect([...createdTables].sort()).toEqual([...ALL_TABLES].sort());
  });
});

describe('assessMigrationState', () => {
  it('reads a database with no tables as empty', () => {
    expect(assessMigrationState({ tableNames: [], recordedMigrationCount: 0 })).toEqual({
      state: 'empty',
      missingTables: ALL_TABLES,
    });
  });

  it('reads every schema table with no history as a raw clone', () => {
    const assessment = assessMigrationState({
      tableNames: [...ALL_TABLES, 'unrelated_table'],
      recordedMigrationCount: 0,
    });
    expect(assessment).toEqual({ state: 'raw-clone', missingTables: [] });
  });

  it('reads an empty history table the same as an absent one', () => {
    // `ss3 db status` creates knex's tables on a raw clone, so they exist but hold no rows.
    const assessment = assessMigrationState({
      tableNames: [...ALL_TABLES, MIGRATIONS_TABLE, 'knex_migrations_lock'],
      recordedMigrationCount: 0,
    });
    expect(assessment.state).toBe('raw-clone');
  });

  it('reads some schema tables with no history as partial, naming the missing ones', () => {
    const assessment = assessMigrationState({
      tableNames: ALL_TABLES.filter((tableName) => tableName !== 'ip_log'),
      recordedMigrationCount: 0,
    });
    expect(assessment).toEqual({ state: 'partial', missingTables: ['ip_log'] });
  });

  it('reads any recorded history as managed, whatever tables exist', () => {
    const assessment = assessMigrationState({
      tableNames: [MIGRATIONS_TABLE],
      recordedMigrationCount: 1,
    });
    expect(assessment.state).toBe('managed');
  });
});

describe('migrateRefusal', () => {
  it('allows an empty database and a managed one', () => {
    expect(migrateRefusal({ state: 'empty', missingTables: ALL_TABLES })).toBeNull();
    expect(migrateRefusal({ state: 'managed', missingTables: [] })).toBeNull();
  });

  it('refuses a raw clone and points at baseline', () => {
    expect(migrateRefusal({ state: 'raw-clone', missingTables: [] })).toMatch(/ss3 db baseline/);
  });

  it('refuses a partial schema and names what is missing', () => {
    expect(migrateRefusal({ state: 'partial', missingTables: ['ip_log', 'licences'] })).toMatch(
      /ip_log, licences/,
    );
  });
});

describe('baselineRefusal', () => {
  it('allows only a raw clone', () => {
    expect(baselineRefusal({ state: 'raw-clone', missingTables: [] })).toBeNull();
  });

  it('refuses an empty database and points at migrate', () => {
    expect(baselineRefusal({ state: 'empty', missingTables: ALL_TABLES })).toMatch(
      /ss3 db migrate/,
    );
  });

  it('refuses a managed database and a partial one', () => {
    expect(baselineRefusal({ state: 'managed', missingTables: [] })).not.toBeNull();
    expect(baselineRefusal({ state: 'partial', missingTables: ['ip_log'] })).not.toBeNull();
  });
});
