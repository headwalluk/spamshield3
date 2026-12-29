/**
 * import-ss2-rules.ts — copies the rule tables out of a Spam Shield 2 database.
 *
 * Address history, messages, accounts, keys and allow-lists are left behind: they are personal data or
 * credentials.
 */

import type { Knex } from 'knex';

/** Rule tables to copy, in an order safe for foreign keys (they have none). */
export const RULE_TABLES = [
  'countries',
  'salutations',
  'bad_words',
  'bad_phrases',
  'bad_opening_phrases',
  'bad_whole_messages',
  'bad_web_hosts',
  'trusted_web_hosts',
  'bad_networks',
  'bad_fields',
  'regex_tests',
] as const;

export type RuleTable = (typeof RULE_TABLES)[number];

export interface TableImportResult {
  table: RuleTable;
  sourceRows: number;
  importedRows: number;
}

/** Rows are small; 500 per statement keeps well inside max_allowed_packet. */
const INSERT_CHUNK = 500;

/**
 * Copy every rule table from `source` into `target`, replacing what is there and keeping row ids.
 * One transaction, so a failure part-way leaves the existing rules untouched.
 */
export async function importSs2Rules(
  source: Knex,
  target: Knex,
  onProgress?: (result: TableImportResult) => void,
): Promise<TableImportResult[]> {
  const results: TableImportResult[] = [];

  await target.transaction(async (trx) => {
    // The rule tables have no FKs between them, but disable checks anyway so the
    // delete order can't matter if that ever changes.
    await trx.raw('SET FOREIGN_KEY_CHECKS = 0');

    try {
      for (const table of RULE_TABLES) {
        const rows = await source<Record<string, unknown>>(table).select('*');

        await trx(table).del();
        for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK) {
          await trx(table).insert(rows.slice(offset, offset + INSERT_CHUNK));
        }

        const [count] = await trx(table).count({ n: '*' });
        const result: TableImportResult = {
          table,
          sourceRows: rows.length,
          importedRows: Number(count?.n ?? 0),
        };
        results.push(result);
        onProgress?.(result);
      }
    } finally {
      await trx.raw('SET FOREIGN_KEY_CHECKS = 1');
    }
  });

  return results;
}
