/**
 * 004_plans_and_provisioning — plans, provisioners, per-key allowed networks, provisioning log.
 *
 * See `docs/accounts-sites-and-keys.md` (*Plans*, *Provisioners*). Additive only, so the 3.3.0 code
 * keeps running against it during a rolling reload. Runs on both schema shapes.
 */

import type { Knex } from 'knex';

/** The seeded plans. `custom` is applied from the CLI only, with per-account limits. */
const PLANS: ReadonlyArray<{
  id: number;
  name: string;
  title: string;
  daily_call_quota: number | null;
  max_sites: number | null;
  max_keys: number | null;
  is_provisionable: number;
}> = [
  {
    id: 1,
    name: 'freelancer',
    title: 'Freelancer',
    daily_call_quota: 50,
    max_sites: 20,
    max_keys: 20,
    is_provisionable: 1,
  },
  {
    id: 2,
    name: 'agency',
    title: 'Agency',
    daily_call_quota: 250,
    max_sites: 100,
    max_keys: 100,
    is_provisionable: 1,
  },
  {
    id: 3,
    name: 'custom',
    title: 'Custom',
    daily_call_quota: null,
    max_sites: null,
    max_keys: null,
    is_provisionable: 0,
  },
];

/** What `provisioning_log` rows record. */
const PROVISIONING_ACTIONS: ReadonlyArray<{ id: number; name: string }> = [
  { id: 1, name: 'account-created' },
  { id: 2, name: 'account-updated' },
  { id: 3, name: 'plan-changed' },
  { id: 4, name: 'state-changed' },
  { id: 5, name: 'key-minted' },
  { id: 6, name: 'key-updated' },
  { id: 7, name: 'key-revoked' },
];

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('plans', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL').primary();
    table.string('name', 32).notNullable().unique('plans_name_UN');
    table.string('title', 64).notNullable();
    table.integer('daily_call_quota').unsigned().nullable();
    table.integer('max_sites').unsigned().nullable();
    table.integer('max_keys').unsigned().nullable();
    table.boolean('is_provisionable').notNullable().defaultTo(false);
  });
  await knex('plans').insert(PLANS);

  await knex.schema.alterTable('licences', (table) => {
    table.specificType('plan_id', 'tinyint(3) unsigned').nullable();
    table.integer('max_keys').unsigned().nullable();
    table.bigInteger('provisioned_by_account_id').unsigned().nullable();
    table.string('external_ref', 64).nullable();

    // Nulls never collide, so accounts without a provisioner are unaffected.
    table.unique(['provisioned_by_account_id', 'external_ref'], {
      indexName: 'licences_provisioner_ref_UN',
    });
    table
      .foreign('plan_id', 'licences_plan_FK')
      .references('id')
      .inTable('plans')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
    table
      .foreign('provisioned_by_account_id', 'licences_provisioner_FK')
      .references('id')
      .inTable('licences')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
  });

  await knex.schema.createTable('api_key_allowed_networks', (table) => {
    table.bigInteger('api_key_id').unsigned().notNullable();
    table.string('cidr', 43).notNullable();
    table.primary(['api_key_id', 'cidr']);

    table
      .foreign('api_key_id', 'api_key_allowed_networks_key_FK')
      .references('id')
      .inTable('api_keys')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
  });

  await knex.schema.createTable('provisioning_actions', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL').primary();
    table.string('name', 32).notNullable().unique('provisioning_actions_name_UN');
  });
  await knex('provisioning_actions').insert(PROVISIONING_ACTIONS);

  // No foreign keys to licences or api_keys: the log outlives what it describes.
  await knex.schema.createTable('provisioning_log', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('provisioner_account_id').unsigned().notNullable();
    table.bigInteger('api_key_id').unsigned().nullable();
    table.bigInteger('account_id').unsigned().nullable();
    table.specificType('action_id', 'tinyint(3) unsigned').notNullable();
    table.string('source_address', 45).notNullable();
    table.text('detail').nullable();
    table.date('action_date').notNullable();
    table.dateTime('created_at').notNullable().defaultTo(knex.fn.now());

    table.index(['provisioner_account_id', 'action_date'], 'provisioning_log_provisioner_IDX');
    table.index(['account_id'], 'provisioning_log_account_IDX');
    table
      .foreign('action_id', 'provisioning_log_action_FK')
      .references('id')
      .inTable('provisioning_actions')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
  });

  await knex('scopes').insert({
    name: 'provision',
    description: 'The /v3/provisioning routes, for a shop that sells accounts',
  });
}

export async function down(knex: Knex): Promise<void> {
  const provisionScope = (await knex('scopes').where({ name: 'provision' }).first('id')) as
    { id: number } | undefined;
  if (provisionScope) {
    await knex('api_key_scopes').where({ scope_id: provisionScope.id }).delete();
    await knex('scopes').where({ id: provisionScope.id }).delete();
  }

  await knex.schema.dropTableIfExists('provisioning_log');
  await knex.schema.dropTableIfExists('provisioning_actions');
  await knex.schema.dropTableIfExists('api_key_allowed_networks');

  await knex.schema.alterTable('licences', (table) => {
    table.dropForeign(['plan_id'], 'licences_plan_FK');
    table.dropForeign(['provisioned_by_account_id'], 'licences_provisioner_FK');
  });
  await knex.schema.alterTable('licences', (table) => {
    table.dropUnique(['provisioned_by_account_id', 'external_ref'], 'licences_provisioner_ref_UN');
  });
  await knex.schema.alterTable('licences', (table) => {
    table.dropColumns('plan_id', 'max_keys', 'provisioned_by_account_id', 'external_ref');
  });

  await knex.schema.dropTableIfExists('plans');
}
