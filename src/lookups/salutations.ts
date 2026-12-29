/**
 * lookups/salutations.ts — greeting phrases, for the tokeniser and the sanity checker.
 *
 * ⚠ Only trimmed and lower-cased, never tokenised: they are matched part-way through tokenising, against
 * text that isn't finished.
 */

import type { Knex } from 'knex';
import type { SalutationLookup } from '../scoring/lookups.js';
import {
  createLookupStore,
  emptyRuleMap,
  toScore,
  type BuiltStore,
  type LookupStore,
} from './store.js';

export interface SalutationRow {
  language: string;
  phrase: string;
  score: unknown;
}

export interface SalutationsStore {
  /** Every distinct phrase, **longest first**. */
  all: string[];
  metas: Record<string, { score: number }>;
}

const EMPTY: SalutationsStore = { all: [], metas: emptyRuleMap() };

/**
 * ⚠ The query returns the longest phrase first and the tokeniser takes the first that matches. Any other
 * order would peel "dear sir" as "dear" and move scores. Of two equal phrases, the first row wins.
 */
export function buildSalutations(rows: readonly SalutationRow[]): BuiltStore<SalutationsStore> {
  const all: string[] = [];
  const metas = emptyRuleMap<{ score: number }>();
  let count = 0;

  for (const row of rows) {
    const phrase = row.phrase.toLowerCase().trim();

    if (typeof metas[phrase] === 'undefined') {
      all.push(phrase);
      metas[phrase] = { score: toScore(row.score) };
    }

    // ss2 counts every row, including the duplicates it discards.
    count += 1;
  }

  return { store: { all, metas }, count };
}

export function createSalutationsLookup(
  db: Knex,
): SalutationLookup & LookupStore<SalutationsStore> {
  const store = createLookupStore<SalutationRow, SalutationsStore>(
    'salutations',
    () =>
      db<SalutationRow>('salutations')
        .select('language', 'phrase', 'score')
        .orderByRaw('LENGTH(phrase) DESC'),
    buildSalutations,
    EMPTY,
  );

  return {
    ...store,
    // ss2's `getSalutations(language)` ignores its argument and returns the
    // combined list; the interface drops the parameter rather than accept one it
    // never honoured.
    getSalutations: () => store.get().all,
    getScore: (phrase) => store.get().metas[phrase]?.score ?? 0.0,
  };
}
