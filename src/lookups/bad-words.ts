/**
 * lookups/bad-words.ts — scored single words, per language (`bad_words`).
 *
 * Ported from ss2 `src/lookups/bad-words.js`. Consumed by the word scanner.
 * Words are canonicalised through the tokeniser at reload time, so the store is
 * keyed by the same sanitised form the scanner splits a message into.
 */

import type { Knex } from 'knex';
import type { BadWordsLookup } from '../scoring/lookups.js';
import { tokenise } from '../scoring/tokeniser.js';
import {
  createLookupStore,
  emptyRuleMap,
  toScore,
  SILENT_LOGGER,
  type BuiltStore,
  type LookupLogger,
  type LookupStore,
} from './store.js';

export interface BadWordRow {
  language: string;
  word: string;
  score: unknown;
}

/** `language → canonicalised word → score`. */
export type BadWordsStore = Record<string, Record<string, number>>;

const EMPTY: BadWordsStore = emptyRuleMap();

/**
 * ⚠ Of two words that tokenise alike, the last row wins. In the phrase tables the first does. Rows that
 * tokenise to nothing are dropped and logged.
 */
export function buildBadWords(
  rows: readonly BadWordRow[],
  logger: LookupLogger = SILENT_LOGGER,
): BuiltStore<BadWordsStore> {
  const words = emptyRuleMap<Record<string, number>>();
  let count = 0;

  for (const row of rows) {
    const { sanitised } = tokenise(row.word, { skipSalutations: true });

    if (!sanitised) {
      logger.error(`Invalid bad word: ${row.word}`);
      continue;
    }

    words[row.language] ??= emptyRuleMap<number>();
    words[row.language]![sanitised] = toScore(row.score);
    count += 1;
  }

  return { store: words, count };
}

/**
 * ⚠ `language` is ignored: every language is searched. The first positive score wins, or else the last
 * score found. Honouring it would change scores. See `docs/rule-lookups.md` §9.
 */
export function scoreWord(
  words: BadWordsStore,
  _language: string | null | undefined,
  word: string | null | undefined,
): number {
  let score = 0.0;

  if (word) {
    for (const language of Object.keys(words)) {
      const languageWords = words[language];

      if (languageWords && typeof languageWords[word] !== 'undefined') {
        score = languageWords[word];
      }

      if (score > 0) {
        break;
      }
    }
  }

  return score;
}

export function createBadWordsLookup(
  db: Knex,
  logger: LookupLogger = SILENT_LOGGER,
): BadWordsLookup & LookupStore<BadWordsStore> {
  const store = createLookupStore<BadWordRow, BadWordsStore>(
    'bad-words',
    () => db<BadWordRow>('bad_words').select('language', 'word', 'score'),
    (rows) => buildBadWords(rows, logger),
    EMPTY,
  );

  return {
    ...store,
    getScore: (language, word) => scoreWord(store.get(), language, word),
  };
}
