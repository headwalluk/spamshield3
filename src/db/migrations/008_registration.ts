/**
 * 008_registration — `pattern_rules` with its two lookups and 21 rules, and a call type.
 *
 * See `docs/rules.md` (*Registration rules*). Additive only, so the previous code keeps running. The
 * call type is inserted only when absent.
 */

import type { Knex } from 'knex';
import { REGISTRATION_SEED_RULES } from '../seed-data/registration-rules.js';

/** What a rule is tested against. */
const PATTERN_TARGETS: ReadonlyArray<{ id: number; name: string }> = [
  { id: 1, name: 'email' },
  { id: 2, name: 'username' },
];

/** What a match means: spam (an email allow-list suppresses it) or undeliverable (never). */
const PATTERN_PURPOSES: ReadonlyArray<{ id: number; name: string }> = [
  { id: 1, name: 'spam' },
  { id: 2, name: 'validity' },
];

const CALL_TYPE = { name: 'classify-registration', description: 'Classify a registration (v3)' };

/** The id of a seeded lookup row by name. */
function idOf(rows: ReadonlyArray<{ id: number; name: string }>, name: string): number {
  const row = rows.find((candidate) => candidate.name === name);
  if (row === undefined) {
    throw new Error(`008: no lookup row named "${name}"`);
  }
  return row.id;
}

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('pattern_targets', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL').primary();
    table.string('name', 32).notNullable().unique('pattern_targets_name_UN');
  });
  await knex('pattern_targets').insert(PATTERN_TARGETS);

  await knex.schema.createTable('pattern_purposes', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL').primary();
    table.string('name', 32).notNullable().unique('pattern_purposes_name_UN');
  });
  await knex('pattern_purposes').insert(PATTERN_PURPOSES);

  await knex.schema.createTable('pattern_rules', (table) => {
    table.increments('id').unsigned().primary();
    table.string('slug', 64).notNullable().unique('pattern_rules_slug_UN');
    table.specificType('target_id', 'tinyint(3) unsigned').notNullable();
    table.specificType('purpose_id', 'tinyint(3) unsigned').notNullable();
    table.string('pattern', 2048).notNullable();
    table.decimal('score', 10, 3).notNullable();
    table.string('description', 255).notNullable();
    // { match: string[], noMatch: string[] }: `ss3 rules pattern` refuses a rule failing its own.
    table.json('examples').nullable();
    table.boolean('is_enabled').notNullable().defaultTo(true);
    table.specificType('created_at', 'datetime NOT NULL DEFAULT CURRENT_TIMESTAMP');
    table.specificType(
      'updated_at',
      'datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
    );

    table
      .foreign('target_id', 'pattern_rules_target_FK')
      .references('id')
      .inTable('pattern_targets')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
    table
      .foreign('purpose_id', 'pattern_rules_purpose_FK')
      .references('id')
      .inTable('pattern_purposes')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
  });
  await knex('pattern_rules').insert(
    REGISTRATION_SEED_RULES.map((rule) => ({
      slug: rule.slug,
      target_id: idOf(PATTERN_TARGETS, rule.target),
      purpose_id: idOf(PATTERN_PURPOSES, rule.purpose),
      pattern: rule.pattern,
      score: rule.score,
      description: rule.description,
      examples: JSON.stringify(rule.examples),
    })),
  );

  const existing = await knex('api_call_types').where({ name: CALL_TYPE.name }).first('id');
  if (existing === undefined) {
    await knex('api_call_types').insert({ ...CALL_TYPE, is_enabled: true });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('pattern_rules');
  await knex.schema.dropTableIfExists('pattern_purposes');
  await knex.schema.dropTableIfExists('pattern_targets');
  // The call type stays: an ss2 import had it before 008, and `api_call_log` may reference it.
}
