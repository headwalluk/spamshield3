/**
 * 001_initial_schema — the schema, ported from Spam Shield 2. See `docs/parity.md` (*Schema*).
 *
 * ⚠ Score columns use `specificType('score', 'float')`. Knex's `.float()` makes a `float(8,2)`, which
 * silently rounds a third decimal place.
 */

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  // ── Licensing ──────────────────────────────────────────────────────────────

  await knex.schema.createTable('licences', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('daily_call_quota').unsigned().notNullable().defaultTo(1);
    table.boolean('is_active').notNullable().defaultTo(true);
    table.boolean('is_admin').notNullable().defaultTo(false);
    table.boolean('is_unmetered').notNullable().defaultTo(false);
    table.boolean('can_create_api_keys').notNullable().defaultTo(false);
    table.boolean('can_create_always_allow_ips').notNullable().defaultTo(false);
    table.boolean('can_create_always_allow_ip_groups').notNullable().defaultTo(false);
    table.string('title', 100).nullable();
  });

  await knex.schema.createTable('api_keys', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.bigInteger('licence_id').unsigned().notNullable();
    table.specificType('key', 'char(32)').notNullable().unique('api_keys_UN');
    table.boolean('is_active').notNullable().defaultTo(true);
    table.string('notes', 100).nullable();
    // Retained for schema compatibility only — ss2's per-licence language was
    // never useful and ss3 uses the default everywhere.
    table.specificType('language', 'char(2)').notNullable().defaultTo('en');

    table
      .foreign('licence_id', 'api_keys_FK')
      .references('id')
      .inTable('licences')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
  });

  await knex.schema.createTable('api_call_types', (table) => {
    // knex's increments() is always int; this table's id is a tinyint in ss2 and
    // is referenced as such by api_call_log.call_type_id, so the FK types match.
    table.specificType('id', 'tinyint(3) unsigned NOT NULL AUTO_INCREMENT').primary();
    table.string('name', 32).notNullable();
    table.string('description', 100).nullable();
    table.boolean('is_enabled').notNullable().defaultTo(true);
  });

  await knex.schema.createTable('api_call_log', (table) => {
    table.bigInteger('licence_id').unsigned().notNullable();
    table.bigInteger('api_key_id').unsigned().notNullable();
    table.dateTime('call_time', { precision: 6 }).notNullable().defaultTo(knex.fn.now(6));
    table.tinyint('call_type_id').unsigned().notNullable();
    // A real DATE, and generated from call_time so the two cannot drift
    // (ss2 filled it from a column default, which is wrong for any backdated row).
    table.primary(['licence_id', 'call_time']);

    table.index(['call_type_id'], 'api_call_log_FK_1');
    table.index(['api_key_id'], 'api_call_log_FK_2');

    table
      .foreign('licence_id', 'api_call_log_FK')
      .references('id')
      .inTable('licences')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
    table
      .foreign('call_type_id', 'api_call_log_FK_1')
      .references('id')
      .inTable('api_call_types')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
    table
      .foreign('api_key_id', 'api_call_log_FK_2')
      .references('id')
      .inTable('api_keys')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
  });

  // knex has no API for generated columns; the quota query groups by this.
  await knex.raw(`
    ALTER TABLE api_call_log
      ADD COLUMN call_date DATE
        GENERATED ALWAYS AS (DATE(call_time)) STORED AFTER call_type_id,
      ADD INDEX api_call_log_licence_id_IDX (licence_id, call_date)
  `);

  // ── Reputation ─────────────────────────────────────────────────────────────

  await knex.schema.createTable('ip_log', (table) => {
    table.specificType('address', 'char(40)').notNullable();
    table.dateTime('event_time', { precision: 6 }).notNullable().defaultTo(knex.fn.now(6));

    // Five flags, not an ENUM. The reputation aggregate SUMs these.
    table.boolean('is_spam').notNullable().defaultTo(false);
    table.boolean('is_failed_login').notNullable().defaultTo(false);
    table.boolean('is_vuln_probe').notNullable().defaultTo(false);
    table.boolean('is_abuse').notNullable().defaultTo(false);
    table.boolean('is_hard_block').notNullable().defaultTo(false);

    table.specificType('country', 'char(2)').notNullable();
    table.string('caller', 100).nullable();

    table.primary(['address', 'event_time']);
    table.index(['event_time', 'address'], 'ip_log_event_time_IDX');
    table.index(['country'], 'ip_log_country_IDX');
    // ss2's ip_log_address_IDX (address, event_date) is dropped — the
    // primary key already leads on address.
  });

  await knex.raw(`
    ALTER TABLE ip_log
      ADD COLUMN event_date DATE
        GENERATED ALWAYS AS (DATE(event_time)) STORED AFTER is_hard_block
  `);

  await knex.schema.createTable('ip_always_allow', (table) => {
    table.bigInteger('licence_id').unsigned().notNullable();
    table.specificType('address', 'char(40)').notNullable();
    table.string('group', 100).notNullable().defaultTo('general');
    table.dateTime('added_when').notNullable().defaultTo(knex.fn.now());
    table.dateTime('expires_when').nullable();
    table.specificType('country', 'char(2)').nullable();

    table.primary(['licence_id', 'address']);
    table
      .foreign('licence_id', 'ip_always_allow_FK')
      .references('id')
      .inTable('licences')
      .onDelete('CASCADE')
      .onUpdate('CASCADE');
  });

  await knex.schema.createTable('ip_always_block', (table) => {
    table.specificType('address', 'char(40)').notNullable().primary();
    table.dateTime('added_when').notNullable().defaultTo(knex.fn.now());
  });

  await knex.schema.createTable('imported_blocklist', (table) => {
    table.specificType('address', 'char(40)').notNullable().primary();
  });

  // ── Rule tables (scores are the tuning surface — FLOAT, exactly as ss2) ─────

  await knex.schema.createTable('countries', (table) => {
    table.specificType('country_code2', 'char(2)').notNullable().primary();
    table.string('name', 100).notNullable();
    table.specificType('score', 'float').notNullable().defaultTo(0);
    table.specificType('country_code3', 'char(3)').nullable();
  });

  await knex.schema.createTable('bad_fields', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.string('field_type', 100).notNullable().defaultTo('email-address');
    table.string('field_value', 100).nullable();
    // bigint, not float — ss2 declared this one as an integer score.
    table.bigInteger('score').notNullable().defaultTo(20);

    table.unique(['field_type', 'field_value'], { indexName: 'bad_fields_field_type_IDX' });
  });

  await knex.schema.createTable('bad_networks', (table) => {
    table.string('network', 100).notNullable().primary();
  });

  await knex.schema.createTable('bad_opening_phrases', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.specificType('language', 'char(2)').notNullable().defaultTo('en');
    table.string('phrase', 100).notNullable().unique('bad_opening_phrases_UN');
    table.specificType('score', 'float').notNullable().defaultTo(2);
    table.boolean('ignore_salutation').notNullable().defaultTo(false);

    table.index(['score'], 'bad_opening_phrases_score_IDX');
  });

  await knex.schema.createTable('bad_phrases', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.specificType('language', 'char(2)').notNullable().defaultTo('en');
    table.string('phrase', 100).notNullable();
    table.specificType('score', 'float').notNullable().defaultTo(0.5);

    table.unique(['language', 'phrase'], { indexName: 'bad_phrases_UN' });
  });

  await knex.schema.createTable('bad_words', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.specificType('language', 'char(2)').notNullable().defaultTo('en');
    table.string('word', 48).notNullable();
    table.specificType('score', 'float').notNullable().defaultTo(2);

    table.unique(['language', 'word'], { indexName: 'bad_words_language_IDX' });
  });

  await knex.schema.createTable('bad_whole_messages', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.string('message', 512).notNullable().unique('bad_whole_messages_UN');
    table.specificType('score', 'float').notNullable().defaultTo(10);
  });

  await knex.schema.createTable('bad_web_hosts', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.string('fqdn', 128).notNullable().unique('bad_web_hosts_fqdn_IDX');
    table.specificType('score', 'float').notNullable().defaultTo(4);
    table.dateTime('added_when').notNullable().defaultTo(knex.fn.now());
    table.boolean('is_permanent').notNullable().defaultTo(false);
    table.boolean('can_be_partial').nullable().defaultTo(false);
  });

  await knex.schema.createTable('trusted_web_hosts', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.string('fqdn', 128).notNullable().unique('trusted_web_hosts_UN');
  });

  await knex.schema.createTable('regex_tests', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.string('name', 100).notNullable().unique('regex_tests_name_IDX');
    table.string('regex', 100).notNullable();
    table.specificType('score', 'float').notNullable().defaultTo(2);
    table.integer('match_threshold').notNullable().defaultTo(1);
    table.boolean('scan_fields').notNullable().defaultTo(false);
    table.boolean('scan_message').notNullable().defaultTo(true);
    table.boolean('scan_message_raw').notNullable().defaultTo(false);
  });

  await knex.schema.createTable('salutations', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.specificType('language', 'char(2)').notNullable().defaultTo('en');
    table.string('phrase', 100).notNullable();
    table.specificType('score', 'float').notNullable().defaultTo(0);

    table.unique(['language', 'phrase'], { indexName: 'salutations_language_IDX' });
  });

  // ── Message log ────────────────────────────────────────────────────────────

  // Ported as-is from ss2. Note `message_body` holds the *tokenised* body, which
  // is why the parity corpus cannot replay the tokeniser or the raw-body
  // classifiers. Whether ss3 should additionally log the raw body is an open
  // decision with a privacy cost — see `docs/parity.md` (*Schema*).
  await knex.schema.createTable('recent_messages', (table) => {
    table.bigIncrements('id').unsigned().primary();
    table.specificType('sender_ip', 'char(40)').notNullable();
    table.string('caller_host_name', 128).notNullable().defaultTo('UNKNOWN');
    table.dateTime('event_time', { precision: 6 }).notNullable().defaultTo(knex.fn.now(6));
    table.text('message_body').notNullable();
    table.boolean('is_ham').notNullable().defaultTo(false);
    table.boolean('is_spam').notNullable().defaultTo(false);
    table.text('message_fields').nullable();
    table.specificType('sender_country', 'char(2)').nullable();
    table.text('classifiers').nullable();
    table.string('result', 128).nullable();
    table.text('notes').nullable();
    table.string('salutation', 128).nullable();
    table.bigInteger('time_to_result').unsigned().nullable();

    table.index(['event_time'], 'recent_messages_event_time_IDX');
  });
}

export async function down(knex: Knex): Promise<void> {
  // Reverse order so foreign keys drop cleanly.
  const tables = [
    'recent_messages',
    'salutations',
    'regex_tests',
    'trusted_web_hosts',
    'bad_web_hosts',
    'bad_whole_messages',
    'bad_words',
    'bad_phrases',
    'bad_opening_phrases',
    'bad_networks',
    'bad_fields',
    'countries',
    'imported_blocklist',
    'ip_always_block',
    'ip_always_allow',
    'ip_log',
    'api_call_log',
    'api_call_types',
    'api_keys',
    'licences',
  ];

  for (const table of tables) {
    await knex.schema.dropTableIfExists(table);
  }
}
