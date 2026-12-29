/**
 * scoring/classifiers/whole-message-checker.ts — exact matches against messages known to be spam.
 */

import type { BadWholeMessagesLookup } from '../lookups.js';
import type { ClassifierResult, ScoringMessage, SyncClassifier } from './types.js';

export const WHOLE_MESSAGE_CHECKER_SLUG = 'whole-message-checker';

export function createWholeMessageChecker(
  badWholeMessages: BadWholeMessagesLookup,
): SyncClassifier<ClassifierResult> {
  return {
    slug: WHOLE_MESSAGE_CHECKER_SLUG,

    scan(message: ScoringMessage, result: ClassifierResult): void {
      for (const badMessage of badWholeMessages.getAll()) {
        // Compared against `sanitised` — the body *including* its salutation —
        // so "Dear sir, <campaign text>" and "<campaign text>" are different
        // messages here. First match wins and stops the scan.
        if (badMessage.sanitised === message.source.sanitised) {
          result.score += badMessage.score;
          message.notes.push(`Message body is an exact match for a known bad message`);
          break;
        }
      }
    },
  };
}
