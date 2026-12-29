/**
 * 013_scrub_version — records which version of the scrub each classification has had.
 *
 * Null on a scrubbed row means it was scrubbed before versions were recorded, so `ss3 db clean` scrubs its
 * detail again. See `docs/privacy.md`. Only adds, so the previous release keeps running against it.
 */

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('classifications', (table) => {
    table.specificType('scrub_version', 'tinyint(3) unsigned').nullable();
    table.index(['scrub_version', 'scrubbed_at'], 'classifications_scrub_version_IDX');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('classifications', (table) => {
    table.dropIndex(['scrub_version', 'scrubbed_at'], 'classifications_scrub_version_IDX');
    table.dropColumn('scrub_version');
  });
}
