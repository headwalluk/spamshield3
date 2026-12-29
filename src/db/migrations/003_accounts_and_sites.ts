/**
 * 003_accounts_and_sites — account details on `licences`, the `sites` table, and key pins.
 *
 * See `docs/accounts-sites-and-keys.md`. Additive only, so the previous code keeps running against it
 * during a rolling reload. Runs on both schema shapes.
 */

import type { Knex } from 'knex';

/** ISO weekday numbers: Monday is 1. */
const WEEKDAYS: ReadonlyArray<{ id: number; name: string }> = [
  { id: 1, name: 'monday' },
  { id: 2, name: 'tuesday' },
  { id: 3, name: 'wednesday' },
  { id: 4, name: 'thursday' },
  { id: 5, name: 'friday' },
  { id: 6, name: 'saturday' },
  { id: 7, name: 'sunday' },
];

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('weekdays', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL').primary();
    table.string('name', 10).notNullable().unique('weekdays_name_UN');
  });
  await knex('weekdays').insert(WEEKDAYS);

  await knex.schema.alterTable('licences', (table) => {
    table.string('email', 254).nullable().unique('licences_email_UN');
    table.string('name', 100).nullable();
    table.string('reporting_email', 254).nullable();
    table.string('reporting_cc', 254).nullable();
    table.specificType('reporting_weekday_id', 'tinyint(3) unsigned').nullable();
    table.boolean('is_paused').notNullable().defaultTo(false);
    table.boolean('is_blocked').notNullable().defaultTo(false);
    table.integer('max_sites').unsigned().nullable();
    table.dateTime('created_at').nullable();
    table.dateTime('last_seen_at').nullable();

    table
      .foreign('reporting_weekday_id', 'licences_weekday_FK')
      .references('id')
      .inTable('weekdays')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
  });
  // Existing licences keep a null created_at; only new ones get the time.
  await knex.raw('ALTER TABLE licences ALTER COLUMN created_at SET DEFAULT current_timestamp()');

  await knex.schema.createTable('sites', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('account_id').unsigned().notNullable();
    table.string('domain', 253).notNullable().unique('sites_domain_UN');
    table.string('title', 100).nullable();
    table.boolean('is_dev').notNullable().defaultTo(false);
    table.dateTime('created_at').notNullable().defaultTo(knex.fn.now());
    table.dateTime('last_seen_at').nullable();

    table.index(['account_id'], 'sites_account_IDX');
    table
      .foreign('account_id', 'sites_account_FK')
      .references('id')
      .inTable('licences')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
  });

  await knex.schema.alterTable('api_keys', (table) => {
    table.bigInteger('site_id').unsigned().nullable().after('licence_id');

    // A pinned key must not silently become an account key when its site goes.
    table
      .foreign('site_id', 'api_keys_site_FK')
      .references('id')
      .inTable('sites')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('api_keys', (table) => {
    table.dropForeign(['site_id'], 'api_keys_site_FK');
  });
  await knex.schema.alterTable('api_keys', (table) => {
    table.dropColumn('site_id');
  });

  await knex.schema.dropTableIfExists('sites');

  await knex.schema.alterTable('licences', (table) => {
    table.dropForeign(['reporting_weekday_id'], 'licences_weekday_FK');
    table.dropUnique(['email'], 'licences_email_UN');
  });
  await knex.schema.alterTable('licences', (table) => {
    table.dropColumns(
      'email',
      'name',
      'reporting_email',
      'reporting_cc',
      'reporting_weekday_id',
      'is_paused',
      'is_blocked',
      'max_sites',
      'created_at',
      'last_seen_at',
    );
  });

  await knex.schema.dropTableIfExists('weekdays');
}
