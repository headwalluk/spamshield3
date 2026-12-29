/**
 * scoring/classifiers/bad-fields.ts — scores field values known to be bad.
 *
 * Matches the value exactly as submitted: case matters, and it isn't tokenised.
 */

import type { BadFieldsLookup } from '../lookups.js';
import type { ClassifierResult, ScoringMessage, SyncClassifier } from './types.js';

export interface BadFieldsResult extends ClassifierResult {
  badFields: { value: string; score: number }[];
}

export const BAD_FIELDS_SLUG = 'bad-fields';

export function createBadFieldsChecker(
  badFields: BadFieldsLookup,
): SyncClassifier<BadFieldsResult> {
  return {
    slug: BAD_FIELDS_SLUG,

    scan(message: ScoringMessage, result: BadFieldsResult): void {
      let badFieldCount = 0;
      result.badFields = [];

      if (message.fields) {
        // Indexed by value alone, so the field's *name* is irrelevant — the same
        // bad address scores whether it arrives as `email`, `reply-to` or
        // `your_email`, which is the point given callers name fields freely.
        const allBadFields = badFields.getAll();

        for (const fieldName of Object.keys(message.fields)) {
          const fieldValue = message.fields[fieldName]!;
          const badField = allBadFields[fieldValue];

          // ⚠ Field values come straight from the request. This is safe only because the map has no prototype:
          // see `emptyRuleMap` in `src/lookups/store.ts`.
          if (typeof badField !== 'undefined') {
            result.score += badField.score;
            result.badFields.push({ value: fieldValue, score: badField.score });
            badFieldCount += 1;
          }
        }
      }

      if (badFieldCount === 1) {
        message.notes.push(`Found one known bad field`);
      } else if (badFieldCount > 1) {
        message.notes.push(`Found ${badFieldCount} known bad fields`);
      }
    },
  };
}
