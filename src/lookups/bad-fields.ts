/**
 * lookups/bad-fields.ts — known-bad form field values (`bad_fields`).
 *
 * Ported from ss2 `src/lookups/bad-fields.js`. Consumed by the bad-field
 * classifier and the `GET /bad-field` route.
 */

import type { Knex } from 'knex';
import type { BadField, BadFieldMeta, BadFieldsLookup } from '../scoring/lookups.js';
import {
  createLookupStore,
  emptyRuleMap,
  toScore,
  type BuiltStore,
  type LookupStore,
} from './store.js';

export interface BadFieldRow {
  field_type: string;
  field_value: string | null;
  score: unknown;
}

export interface BadFieldsStore {
  fields: BadField[];
  indexed: Record<string, BadFieldMeta>;
}

const EMPTY: BadFieldsStore = { fields: [], indexed: emptyRuleMap() };

/**
 * Hold the rules as rows, for listing, and by value, for scoring.
 *
 * ⚠ Keyed on the value alone, so of two rules with one value the last wins. A NULL value becomes the
 * key `"null"`.
 */
export function buildBadFields(rows: readonly BadFieldRow[]): BuiltStore<BadFieldsStore> {
  const fields: BadField[] = [];
  const indexed = emptyRuleMap<BadFieldMeta>();

  for (const row of rows) {
    const score = toScore(row.score);

    fields.push({ type: row.field_type, value: row.field_value, score });
    indexed[String(row.field_value)] = { score };
  }

  return { store: { fields, indexed }, count: fields.length };
}

export function createBadFieldsLookup(db: Knex): BadFieldsLookup & LookupStore<BadFieldsStore> {
  const store = createLookupStore<BadFieldRow, BadFieldsStore>(
    'bad-fields',
    () => db<BadFieldRow>('bad_fields').select('field_type', 'field_value', 'score'),
    buildBadFields,
    EMPTY,
  );

  return {
    ...store,
    getValues: () => store.get().fields,
    getAll: () => store.get().indexed,
  };
}
