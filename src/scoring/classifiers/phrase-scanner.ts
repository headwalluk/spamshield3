/**
 * scoring/classifiers/phrase-scanner.ts — scores bad phrases anywhere in the body.
 *
 * The body and the phrases are both padded with spaces, so only whole words match.
 */

import { phraseScanner as phraseScannerConfig } from '../config.js';
import type { BadPhrasesLookup } from '../lookups.js';
import {
  round2,
  type SyncClassifier,
  type ClassifierResult,
  type ScoringMessage,
} from './types.js';

export interface PhraseScannerResult extends ClassifierResult {
  /** One entry per matching phrase, in rule order. `score` is accumulated. */
  phrases: { phrase: string; score: number; count: number }[];
  accumulator: number;
}

export const PHRASE_SCANNER_SLUG = 'phrase-scanner';

export function createPhraseScanner(
  badPhrases: BadPhrasesLookup,
): SyncClassifier<PhraseScannerResult> {
  return {
    slug: PHRASE_SCANNER_SLUG,

    scan(message: ScoringMessage, result: PhraseScannerResult): void {
      const allBadPhrases = badPhrases.getAll(message.licence.language);

      result.phrases = [];
      result.accumulator = 1 + phraseScannerConfig.accumulator;

      let totalPhraseCount = 0;
      let uniquePhraseCount = 0;

      for (const badPhrase of allBadPhrases) {
        // ⚠ Counting by `split().length - 1` does not see *overlapping*
        // occurrences: ' a a ' occurs once in ' a a a ', not twice, because the
        // split consumes the shared space. Preserved — it is the count the
        // scores were tuned against.
        const foundCount = message.source.sanitisedPadded.split(badPhrase.paddedPhrase).length - 1;

        if (foundCount > 0) {
          totalPhraseCount += foundCount;
          uniquePhraseCount += 1;

          // ⚠ Applied first and increased afterwards, the opposite of the word scanner: `docs/parity.md`
          // (*Scoring traps*).
          const phraseTotalScore = badPhrase.score * foundCount * result.accumulator;
          result.score += phraseTotalScore;

          result.phrases.push({
            phrase: badPhrase.phrase,
            score: round2(phraseTotalScore),
            count: foundCount,
          });

          result.accumulator += phraseScannerConfig.accumulator;
        }
      }

      result.score = round2(result.score);
      result.accumulator = round2(result.accumulator);

      if (uniquePhraseCount === 0) {
        result.score = phraseScannerConfig.cleanScore;
      } else if (uniquePhraseCount === 1) {
        message.notes.push(`Found one bad phrase (total instances=${totalPhraseCount})`);
      } else {
        message.notes.push(
          `Found ${uniquePhraseCount} bad phrases (total instances=${totalPhraseCount})`,
        );
      }
    },
  };
}
