/**
 * scoring/classifiers/opening-phrase-scanner.ts — scores messages that begin with a bad phrase.
 *
 * Only the first match scores.
 */

import type { BadOpeningPhrasesLookup } from '../lookups.js';
import type { ClassifierResult, ScoringMessage, SyncClassifier } from './types.js';

export interface OpeningPhraseScannerResult extends ClassifierResult {
  /** The matched phrase, or `''` when nothing matched. */
  phrase: string;
}

export const OPENING_PHRASE_SCANNER_SLUG = 'opening-phrase-scanner';

export function createOpeningPhraseScanner(
  badOpeningPhrases: BadOpeningPhrasesLookup,
): SyncClassifier<OpeningPhraseScannerResult> {
  return {
    slug: OPENING_PHRASE_SCANNER_SLUG,

    scan(message: ScoringMessage, result: OpeningPhraseScannerResult): void {
      const allBadOpeningPhrases = badOpeningPhrases.getAll(message.licence.language);

      result.phrase = '';

      for (const badOpeningPhrase of allBadOpeningPhrases) {
        // ⚠ A trailing space is required, so the phrase must be *followed* by
        // something. A message consisting of exactly the phrase and nothing
        // else does not match here — the canonicalised body has no trailing
        // space. `whole-message-checker` is what catches those.
        const badPhrase = `${badOpeningPhrase.phrase} `;
        const phraseLength = badPhrase.length;

        // The lookup returns the longest rules first, so the first match is the
        // most specific one.
        if (
          message.source.sanitisedWithoutSalutation.length >= phraseLength &&
          message.source.sanitisedWithoutSalutation.substring(0, phraseLength) === badPhrase
        ) {
          result.phrase = badPhrase.trim();
          result.score += badOpeningPhrase.score;
          message.notes.push(`Found a known bad opening phrase`);
          break;
        }

        // ⚠ Only after the salutation-stripped test fails, and only for rules
        // flagged `ignoreSalutation`, is the body *with* its salutation tried.
        // That second chance exists for phrases which are themselves greeting-
        // like, where peeling would have eaten the very text being matched.
        if (badOpeningPhrase.ignoreSalutation) {
          if (
            message.source.sanitised.length >= phraseLength &&
            message.source.sanitised.substring(0, phraseLength) === badPhrase
          ) {
            result.phrase = badPhrase.trim();
            result.score += badOpeningPhrase.score;
            message.notes.push(`Found a known bad opening phrase (ignoring the salutation)`);
            break;
          }
        }
      }
    },
  };
}
