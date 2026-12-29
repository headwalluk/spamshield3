/** lookups/bad-whole-messages.ts — entire messages known to be spam, longest first. */

import type { Knex } from 'knex';
import type { BadWholeMessage, BadWholeMessagesLookup } from '../scoring/lookups.js';
import { tokenise } from '../scoring/tokeniser.js';
import { createLookupStore, toScore, type BuiltStore, type LookupStore } from './store.js';

export interface BadWholeMessageRow {
  message: string;
  score: unknown;
}

const EMPTY: BadWholeMessage[] = [];

/**
 * ⚠ No de-duplication and no empty-result filtering, unlike the phrase tables:
 * ss2 pushes every row straight through the tokeniser. A row that canonicalises
 * to an empty string therefore stays in the list as `sanitised: ''`, which the
 * checker must not treat as a match against an empty body.
 */
export function buildBadWholeMessages(
  rows: readonly BadWholeMessageRow[],
): BuiltStore<BadWholeMessage[]> {
  const messages = rows.map((row) => ({
    sanitised: tokenise(row.message, { skipSalutations: true }).sanitised,
    score: toScore(row.score),
  }));

  return { store: messages, count: messages.length };
}

export function createBadWholeMessagesLookup(
  db: Knex,
): BadWholeMessagesLookup & LookupStore<BadWholeMessage[]> {
  const store = createLookupStore<BadWholeMessageRow, BadWholeMessage[]>(
    'bad-whole-messages',
    () =>
      db<BadWholeMessageRow>('bad_whole_messages')
        .select('message', 'score')
        .orderByRaw('LENGTH(message) DESC'),
    buildBadWholeMessages,
    EMPTY,
  );

  return { ...store, getAll: () => store.get() };
}
