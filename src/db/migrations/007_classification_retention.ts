/**
 * 007_classification_retention — the per-account `store_inputs` switch and the scrub's index.
 *
 * See `docs/privacy.md`. Additive only, so the 3.9.0 code keeps running against it
 * during a rolling reload. Runs on both schema shapes.
 */

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('licences', (table) => {
    // False: this account's classifications are stored already scrubbed.
    table.boolean('store_inputs').notNullable().defaultTo(true);
  });

  await knex.schema.alterTable('classifications', (table) => {
    table.index(['scrubbed_at', 'created_at'], 'classifications_scrub_IDX');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('classifications', (table) => {
    table.dropIndex(['scrubbed_at', 'created_at'], 'classifications_scrub_IDX');
  });

  await knex.schema.alterTable('licences', (table) => {
    table.dropColumn('store_inputs');
  });
}
