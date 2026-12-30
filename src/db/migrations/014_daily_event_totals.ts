/**
 * 014_daily_event_totals — how many events of each type were recorded on each day.
 *
 * Filled from `ip_log` by `ss3 metrics refresh` and read by `GET /v3/metrics`. See `docs/metrics.md`. Only adds,
 * so the previous release keeps running against it.
 */

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('daily_event_totals', (table) => {
    table.date('event_date').notNullable().primary();
    table.integer('spam').unsigned().notNullable().defaultTo(0);
    table.integer('failed_logins').unsigned().notNullable().defaultTo(0);
    table.integer('vuln_probes').unsigned().notNullable().defaultTo(0);
    table.integer('network_abuse').unsigned().notNullable().defaultTo(0);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('daily_event_totals');
}
