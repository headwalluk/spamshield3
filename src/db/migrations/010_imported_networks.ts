/**
 * 010_imported_networks — third-party network ranges, kept apart from the hand-entered
 * `bad_networks`. See `docs/imported-networks.md`. Additive only, so the previous code keeps
 * running against it during a rolling reload.
 */

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('network_sources', (table) => {
    table.string('slug', 50).notNullable().primary();
    table.string('credit', 100).notNullable();
    table.string('copyright', 255).notNullable();
    table.string('terms_url', 255).notNullable();
    table.dateTime('published_at').notNullable();
    // Set from the database clock, which is also what decides whether the import has expired.
    table.dateTime('fetched_at').notNullable();
    table.integer('network_count').unsigned().notNullable();
  });

  await knex.schema.createTable('imported_networks', (table) => {
    table.string('source_slug', 50).notNullable();
    table.string('network', 43).notNullable();

    table.primary(['source_slug', 'network']);
    table
      .foreign('source_slug', 'imported_networks_source_FK')
      .references('slug')
      .inTable('network_sources');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('imported_networks');
  await knex.schema.dropTableIfExists('network_sources');
}
