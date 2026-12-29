/**
 * 012_base_data — the rows a new database needs before the server can start.
 *
 * See `docs/getting-started.md`. Adds only what is missing, so a database that came from Spam
 * Shield 2 keeps its own rows and scores.
 */

import type { Knex } from 'knex';
import { COUNTRIES } from '../seed-data/countries.js';

/** Every call type the server meters against. */
export const CALL_TYPES: ReadonlyArray<{ name: string; description: string; is_enabled: boolean }> =
  [
    {
      name: 'ip-reputation',
      description: 'Query and report IP address reputation',
      is_enabled: true,
    },
    { name: 'classify-message', description: 'Check a message for spam', is_enabled: true },
    { name: 'scan-url', description: 'Check a URL for malicious content', is_enabled: false },
    { name: 'classify-comment', description: 'Classify a comment (v3)', is_enabled: true },
    { name: 'classify-forum-post', description: 'Classify a forum post (v3)', is_enabled: true },
    {
      name: 'classify-registration',
      description: 'Classify a registration (v3)',
      is_enabled: true,
    },
  ];

export async function up(knex: Knex): Promise<void> {
  const present = (await knex('api_call_types').select('name')) as { name: string }[];
  const presentNames = new Set(present.map((row) => row.name));
  const missing = CALL_TYPES.filter((callType) => !presentNames.has(callType.name));
  if (missing.length > 0) {
    await knex('api_call_types').insert(missing);
  }

  if ((await knex('countries').first('country_code2')) === undefined) {
    await knex('countries').insert(
      COUNTRIES.map(([code2, code3, name]) => ({
        country_code2: code2,
        country_code3: code3,
        name,
        score: 0,
      })),
    );
  }
}

export async function down(): Promise<void> {
  // Nothing to undo: these rows can't be told apart from ones that were already there.
}
