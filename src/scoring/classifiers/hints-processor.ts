/**
 * scoring/classifiers/hints-processor.ts — reads the caller's hints from `spam-shield-hints`.
 *
 * ⚠ `force-to-spam` adds 100, by design: a site can report spam it has already caught. Anyone with a key
 * can send it.
 */

import { hints as hintsConfig } from '../config.js';
import type { ClassifierResult, ScoringMessage, SyncClassifier } from './types.js';

/** The reserved field name callers put hints in. */
export const HINTS_FIELD_NAME = 'spam-shield-hints';

export const HINTS_PROCESSOR_SLUG = 'hints-processor';

/**
 * ⚠ Carries no findings array — ss2 records only the score for this classifier,
 * and the corpus asserts on that exact shape.
 */
export type HintsProcessorResult = ClassifierResult;

export function createHintsProcessor(): SyncClassifier<HintsProcessorResult> {
  return {
    slug: HINTS_PROCESSOR_SLUG,

    scan(message: ScoringMessage, result: HintsProcessorResult): void {
      let isSuggestedSpam = false;

      for (const fieldName of Object.keys(message.fields)) {
        if (fieldName !== HINTS_FIELD_NAME) {
          continue;
        }

        for (const hint of message.fields[fieldName]!.split(',')) {
          // Other hints are ignored. ss2 accepted `set-by-user` but did nothing with it.
          if (hint === 'force-to-spam') {
            // ⚠ Not `break` — a field of `force-to-spam,force-to-spam` scores
            // 200. Harmless given 100 already forces spam, but it is the
            // recorded score, so the corpus sees it.
            result.score += hintsConfig.forceToSpam;
            isSuggestedSpam = true;
          }
        }
      }

      if (isSuggestedSpam) {
        message.notes.push(`The caller suggests this message is spam`);
      }
    },
  };
}
