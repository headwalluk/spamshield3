/**
 * 006_v3_call_types — the `api_call_types` rows the comment and forum-post routes meter against.
 *
 * See `docs/api-v3.md`. Rows only, inserted when absent, so it runs on an instance imported from
 * ss2 and on a fresh one alike. The server refuses to start without them.
 */

import type { Knex } from 'knex';

/** The call types this migration owns. */
const CALL_TYPES: ReadonlyArray<{ name: string; description: string }> = [
  { name: 'classify-comment', description: 'Classify a comment (v3)' },
  { name: 'classify-forum-post', description: 'Classify a forum post (v3)' },
];

export async function up(knex: Knex): Promise<void> {
  for (const callType of CALL_TYPES) {
    const existing = await knex('api_call_types').where({ name: callType.name }).first('id');
    if (existing === undefined) {
      await knex('api_call_types').insert({ ...callType, is_enabled: true });
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  // Refused by `api_call_log`'s foreign key once a call has been metered against a row.
  await knex('api_call_types')
    .whereIn(
      'name',
      CALL_TYPES.map((callType) => callType.name),
    )
    .delete();
}
