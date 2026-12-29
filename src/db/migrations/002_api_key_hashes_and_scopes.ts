/**
 * 002_api_key_hashes_and_scopes — hashed key lookup, and per-key scopes for /v3.
 *
 * See `docs/accounts-sites-and-keys.md` (*API keys*). Runs on both schema shapes: a fresh 001 and a
 * baselined ss2 clone (whose `api_keys.is_active` is `int(10)`).
 */

import type { Knex } from 'knex';

/** Seeded scope names. `/v3` route guards refer to these by name. */
const SCOPES: ReadonlyArray<{ name: string; description: string }> = [
  { name: 'classify', description: 'POST /v3/classify/*' },
  { name: 'events', description: 'POST /v3/events: writes global IP reputation' },
  { name: 'feedback', description: 'POST /v3/classifications/{id}/feedback' },
  { name: 'allow-list', description: 'Account- and site-scope allow-list entries' },
  { name: 'fleet', description: 'X-Caller may name any site on the instance' },
  { name: 'metrics', description: "GET /v3/metrics for the key's own account" },
  { name: 'instance-metrics', description: 'GET /v3/metrics for the whole instance' },
];

/** What every existing key is granted, so it keeps doing on v3 what it does on legacy. */
const EXISTING_KEY_SCOPES = ['classify', 'events', 'feedback', 'allow-list'];

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('api_keys', (table) => {
    table.binary('key_hash', 32).nullable().after('key');
    table.string('key_hint', 16).nullable().after('key_hash');
  });

  await knex.raw(
    "UPDATE api_keys SET key_hash = UNHEX(SHA2(`key`, 256)), key_hint = CONCAT(LEFT(`key`, 4), '…', RIGHT(`key`, 4))",
  );

  // New keys store only the hash; the plaintext column is dropped in a later migration.
  await knex.raw('ALTER TABLE api_keys MODIFY `key` char(32) NULL');
  await knex.raw('ALTER TABLE api_keys MODIFY key_hash binary(32) NOT NULL');
  await knex.schema.alterTable('api_keys', (table) => {
    table.unique(['key_hash'], { indexName: 'api_keys_key_hash_UN' });
  });

  await knex.schema.createTable('scopes', (table) => {
    table.specificType('id', 'tinyint(3) unsigned NOT NULL AUTO_INCREMENT').primary();
    table.string('name', 32).notNullable().unique('scopes_name_UN');
    table.string('description', 100).nullable();
  });
  await knex('scopes').insert(SCOPES);

  await knex.schema.createTable('api_key_scopes', (table) => {
    table.bigInteger('api_key_id').unsigned().notNullable();
    table.specificType('scope_id', 'tinyint(3) unsigned').notNullable();
    table.primary(['api_key_id', 'scope_id']);

    table
      .foreign('api_key_id', 'api_key_scopes_key_FK')
      .references('id')
      .inTable('api_keys')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
    table
      .foreign('scope_id', 'api_key_scopes_scope_FK')
      .references('id')
      .inTable('scopes')
      .onDelete('RESTRICT')
      .onUpdate('CASCADE');
  });

  await knex.raw(
    `INSERT INTO api_key_scopes (api_key_id, scope_id)
       SELECT api_keys.id, scopes.id FROM api_keys CROSS JOIN scopes
       WHERE scopes.name IN (${EXISTING_KEY_SCOPES.map(() => '?').join(', ')})`,
    EXISTING_KEY_SCOPES,
  );
}

export async function down(knex: Knex): Promise<void> {
  const hashOnly = (await knex('api_keys').whereNull('key').count({ total: '*' }).first()) as
    { total: number | string } | undefined;
  if (Number(hashOnly?.total ?? 0) > 0) {
    throw new Error(
      `${hashOnly?.total} API key(s) exist only as a hash and would be lost. Revoke and delete them first.`,
    );
  }

  await knex.schema.dropTableIfExists('api_key_scopes');
  await knex.schema.dropTableIfExists('scopes');
  await knex.schema.alterTable('api_keys', (table) => {
    table.dropUnique(['key_hash'], 'api_keys_key_hash_UN');
  });
  await knex.raw('ALTER TABLE api_keys MODIFY `key` char(32) NOT NULL');
  await knex.schema.alterTable('api_keys', (table) => {
    table.dropColumn('key_hint');
    table.dropColumn('key_hash');
  });
}
