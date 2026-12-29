/**
 * 005_classifications — the record of every v3 classification, and its two lookups.
 *
 * See `docs/privacy.md`. Additive only, so the 3.4.0 code keeps running against it
 * during a rolling reload. Runs on both schema shapes.
 */

import type { Knex } from 'knex';

/** The classify kinds. A kind is listed here before its route ships. */
const OBJECT_KINDS: ReadonlyArray<{ id: number; name: string }> = [
  { id: 1, name: 'contact-message' },
  { id: 2, name: 'comment' },
  { id: 3, name: 'forum-post' },
  { id: 4, name: 'registration' },
  { id: 5, name: 'order' },
  { id: 6, name: 'email' },
  { id: 7, name: 'ip' },
  { id: 8, name: 'network' },
];

/** The three verdicts every kind answers with. */
const VERDICTS: ReadonlyArray<{ id: number; name: string }> = [
  { id: 1, name: 'ham' },
  { id: 2, name: 'neutral' },
  { id: 3, name: 'spam' },
];

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('object_kinds', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL').primary();
    table.string('name', 32).notNullable().unique('object_kinds_name_UN');
  });
  await knex('object_kinds').insert(OBJECT_KINDS);

  await knex.schema.createTable('verdicts', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL').primary();
    table.string('name', 16).notNullable().unique('verdicts_name_UN');
  });
  await knex('verdicts').insert(VERDICTS);

  // No foreign keys to licences, api_keys or sites: the record outlives what it describes.
  await knex.schema.createTable('classifications', (table) => {
    table.binary('id', 16).notNullable().primary();
    table.specificType('kind_id', 'tinyint(3) unsigned').notNullable();
    table.bigInteger('licence_id').unsigned().notNullable();
    table.bigInteger('api_key_id').unsigned().notNullable();
    table.bigInteger('site_id').unsigned().nullable();
    table.specificType('created_at', 'datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)');
    table.specificType('verdict_id', 'tinyint(3) unsigned').notNullable();
    table.decimal('score', 10, 3).notNullable();
    table.string('profile', 32).notNullable();
    table.specificType('client_ip_bin', 'varbinary(16)').nullable();
    table.string('reference', 128).nullable();
    table.json('input').nullable();
    table.json('detail').nullable();
    table.dateTime('scrubbed_at').nullable();

    table.index(['licence_id', 'created_at'], 'classifications_licence_IDX');
    table.index(['site_id', 'created_at'], 'classifications_site_IDX');
    table.index(['client_ip_bin', 'created_at'], 'classifications_client_ip_IDX');
    table.index(['created_at'], 'classifications_created_IDX');
    table
      .foreign('kind_id', 'classifications_kind_FK')
      .references('id')
      .inTable('object_kinds')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
    table
      .foreign('verdict_id', 'classifications_verdict_FK')
      .references('id')
      .inTable('verdicts')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('classifications');
  await knex.schema.dropTableIfExists('verdicts');
  await knex.schema.dropTableIfExists('object_kinds');
}
