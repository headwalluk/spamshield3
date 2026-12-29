/**
 * 009_blocked_emails — `blocked_emails`, the operator's list of addresses to score as spam.
 *
 * See `docs/rules.md` (*Blocked email addresses*). Additive only, so the previous code keeps
 * running against it during a rolling reload. Addresses are stored normalised.
 */

import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('blocked_emails', (table) => {
    table.increments('id').unsigned().primary();
    table.string('address', 254).notNullable().unique('blocked_emails_address_UN');
    table.decimal('score', 10, 3).notNullable().defaultTo(10);
    table.string('note', 255).nullable();
    table.specificType('created_at', 'datetime NOT NULL DEFAULT CURRENT_TIMESTAMP');
    table.specificType(
      'updated_at',
      'datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
    );
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('blocked_emails');
}
