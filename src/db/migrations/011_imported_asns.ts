/**
 * 011_imported_asns — third-party datacenter ASNs, added to the shipped list. See
 * `docs/datacenter-asns.md`. Additive only, so the previous code keeps running against it during a
 * rolling reload.
 */

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('asn_sources', (table) => {
    table.string('slug', 50).notNullable().primary();
    table.dateTime('fetched_at').notNullable();
    table.integer('asn_count').unsigned().notNullable();
  });

  await knex.schema.createTable('imported_asns', (table) => {
    table.string('source_slug', 50).notNullable();
    table.integer('asn').unsigned().notNullable();

    table.primary(['source_slug', 'asn']);
    table
      .foreign('source_slug', 'imported_asns_source_FK')
      .references('slug')
      .inTable('asn_sources');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('imported_asns');
  await knex.schema.dropTableIfExists('asn_sources');
}
