/**
 * lookups/regex-tests.ts — the operator's regular-expression rules.
 *
 * A rule says what it is tested against and how many matches it needs.
 */

import type { Knex } from 'knex';
import type { RegexTest, RegexTestsLookup } from '../scoring/lookups.js';
import {
  createLookupStore,
  emptyRuleMap,
  toFlag,
  toScore,
  SILENT_LOGGER,
  type BuiltStore,
  type LookupLogger,
  type LookupStore,
} from './store.js';

export interface RegexTestRow {
  name: string;
  regex: string;
  score: unknown;
  requiredMatchCount: unknown;
  scan_fields: unknown;
  scan_message: unknown;
  scan_message_raw: unknown;
}

export type RegexTestsStore = Record<string, RegexTest>;

const EMPTY: RegexTestsStore = emptyRuleMap();

/**
 * Compile each pattern once per reload. An invalid one is logged and skipped.
 *
 * ⚠ The objects are shared between requests and have the `g` flag, so `lastIndex` persists. Use `match`
 * or `matchAll`, never repeated `.test()` or `.exec()`.
 */
export function buildRegexTests(
  rows: readonly RegexTestRow[],
  logger: LookupLogger = SILENT_LOGGER,
): BuiltStore<RegexTestsStore> {
  const tests = emptyRuleMap<RegexTest>();
  let count = 0;

  for (const row of rows) {
    let regex: RegExp;

    try {
      regex = new RegExp(row.regex, 'g');
    } catch (error) {
      logger.error(`Invalid regex test "${row.name}": ${(error as Error).message}`);
      continue;
    }

    tests[row.name] = {
      rawExpression: row.regex,
      regex,
      score: toScore(row.score),
      requiredMatchCount: toScore(row.requiredMatchCount),
      scanFields: toFlag(row.scan_fields),
      scanMessageSanitised: toFlag(row.scan_message),
      scanMessageRaw: toFlag(row.scan_message_raw),
    };
    count += 1;
  }

  return { store: tests, count };
}

export function createRegexTestsLookup(
  db: Knex,
  logger: LookupLogger = SILENT_LOGGER,
): RegexTestsLookup & LookupStore<RegexTestsStore> {
  const store = createLookupStore<RegexTestRow, RegexTestsStore>(
    'regex-tests',
    () =>
      db<RegexTestRow>('regex_tests').select(
        'name',
        'regex',
        'score',
        'scan_fields',
        'scan_message',
        'scan_message_raw',
        { requiredMatchCount: 'match_threshold' },
      ),
    (rows) => buildRegexTests(rows, logger),
    EMPTY,
  );

  return { ...store, getTests: () => store.get() };
}
