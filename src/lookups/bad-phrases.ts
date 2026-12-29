/**
 * lookups/bad-phrases.ts — scored phrases matched anywhere in the body.
 *
 * Rules are tokenised at load, so readable phrases in the table still match disguised spam.
 */

import type { Knex } from 'knex';
import type { BadPhrase, BadPhrasesLookup } from '../scoring/lookups.js';
import { tokenise } from '../scoring/tokeniser.js';
import { createLookupStore, toScore, type BuiltStore, type LookupStore } from './store.js';

export interface BadPhraseRow {
  language: string;
  phrase: string;
  score: unknown;
}

const EMPTY: BadPhrase[] = [];

/**
 * ⚠ Of two phrases that tokenise alike in one language, the first row wins, and the query sets no order.
 * The same phrase in two languages is two rules, and scores twice. Rows that tokenise to nothing are
 * dropped.
 */
export function buildBadPhrases(rows: readonly BadPhraseRow[]): BuiltStore<BadPhrase[]> {
  const phrases: BadPhrase[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const { sanitised } = tokenise(row.phrase, { skipSalutations: true });
    if (!sanitised) {
      continue;
    }

    const key = `${sanitised} (${row.language})`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    phrases.push({
      phrase: sanitised,
      paddedPhrase: ` ${sanitised} `,
      score: toScore(row.score),
    });
  }

  return { store: phrases, count: phrases.length };
}

export function createBadPhrasesLookup(db: Knex): BadPhrasesLookup & LookupStore<BadPhrase[]> {
  const store = createLookupStore<BadPhraseRow, BadPhrase[]>(
    'bad-phrases',
    () => db<BadPhraseRow>('bad_phrases').select('language', 'phrase', 'score'),
    buildBadPhrases,
    EMPTY,
  );

  return { ...store, getAll: () => store.get() };
}
