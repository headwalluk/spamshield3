/**
 * lookups/bad-opening-phrases.ts — phrases scored only at the start of a message.
 *
 * Tokenised at load, like `bad-phrases`. `ignoreSalutation` picks which form of the body is tested.
 */

import type { Knex } from 'knex';
import type { BadOpeningPhrase, BadOpeningPhrasesLookup } from '../scoring/lookups.js';
import { tokenise } from '../scoring/tokeniser.js';
import { createLookupStore, toFlag, toScore, type BuiltStore, type LookupStore } from './store.js';

export interface BadOpeningPhraseRow {
  language: string;
  phrase: string;
  score: unknown;
  ignore_salutation: unknown;
}

const EMPTY: BadOpeningPhrase[] = [];

/**
 * ⚠ The query returns the longest phrase first and the classifier stops at its first match, so the
 * most specific opening wins. Of two phrases that tokenise alike in one language, the first is kept.
 */
export function buildBadOpeningPhrases(
  rows: readonly BadOpeningPhraseRow[],
): BuiltStore<BadOpeningPhrase[]> {
  const phrases: BadOpeningPhrase[] = [];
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
      score: toScore(row.score),
      ignoreSalutation: toFlag(row.ignore_salutation),
    });
  }

  return { store: phrases, count: phrases.length };
}

export function createBadOpeningPhrasesLookup(
  db: Knex,
): BadOpeningPhrasesLookup & LookupStore<BadOpeningPhrase[]> {
  const store = createLookupStore<BadOpeningPhraseRow, BadOpeningPhrase[]>(
    'bad-opening-phrases',
    () =>
      db<BadOpeningPhraseRow>('bad_opening_phrases')
        .select('language', 'phrase', 'score', 'ignore_salutation')
        .orderByRaw('LENGTH(phrase) DESC'),
    buildBadOpeningPhrases,
    EMPTY,
  );

  return { ...store, getAll: () => store.get() };
}
