/**
 * lookups/blocked-emails.ts — operator-blocked email addresses (`blocked_emails`).
 *
 * See `docs/rules.md` (*Blocked email addresses*). Rows are stored normalised, and re-normalised
 * on load so a row written by hand still meets the scanner's form. Unparseable rows are skipped.
 */

import type { Knex } from 'knex';
import { normaliseEmailAddress } from '../email/addresses.js';
import type { BlockedEmailsLookup } from '../scoring/lookups.js';
import {
  createLookupStore,
  emptyRuleMap,
  toScore,
  type BuiltStore,
  type LookupStore,
} from './store.js';

export interface BlockedEmailRow {
  address: string;
  score: unknown;
}

/** Normalised address → score, null-prototype so a prototype key never reads as a hit. */
export type BlockedEmailsStore = Readonly<Record<string, number>>;

/** Index the rows by normalised address. */
export function buildBlockedEmails(
  rows: readonly BlockedEmailRow[],
): BuiltStore<BlockedEmailsStore> {
  const scores = emptyRuleMap<number>();
  for (const row of rows) {
    const address = normaliseEmailAddress(row.address);
    if (address !== null) {
      scores[address] = toScore(row.score);
    }
  }
  return { store: scores, count: Object.keys(scores).length };
}

export function createBlockedEmailsLookup(
  db: Knex,
): BlockedEmailsLookup & LookupStore<BlockedEmailsStore> {
  const store = createLookupStore<BlockedEmailRow, BlockedEmailsStore>(
    'blocked-emails',
    () => db<BlockedEmailRow>('blocked_emails').select('address', 'score'),
    buildBlockedEmails,
    emptyRuleMap<number>(),
  );

  return { ...store, getScore: (address) => store.get()[address] };
}
