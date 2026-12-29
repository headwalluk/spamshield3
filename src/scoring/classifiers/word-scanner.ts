/**
 * scoring/classifiers/word-scanner.ts — scores bad words in the body.
 *
 * Repeating a word multiplies its own score. Each different word raises the multiplier for the next, so
 * several different words score more than one repeated.
 */

import { wordScanner as wordScannerConfig } from '../config.js';
import { emptyRuleMap } from '../../lookups/store.js';
import type { BadWordsLookup } from '../lookups.js';
import {
  round2,
  type SyncClassifier,
  type ClassifierResult,
  type ScoringMessage,
} from './types.js';

export interface WordScannerResult extends ClassifierResult {
  /** One entry per distinct bad word, in first-seen order. */
  words: { word: string; score: number; count: number }[];
  /** The multiplier after the last word — reported, not just used. */
  accumulator: number;
  /** The total before the accumulator is applied. */
  baseScore: number;
}

interface FoundWord {
  testWord: string;
  /** The rule's score for one occurrence. */
  wordScore: number;
  /** `wordScore × count`. */
  score: number;
  count: number;
}

export const WORD_SCANNER_SLUG = 'word-scanner';

export function createWordScanner(badWords: BadWordsLookup): SyncClassifier<WordScannerResult> {
  return {
    slug: WORD_SCANNER_SLUG,

    scan(message: ScoringMessage, result: WordScannerResult): void {
      // Null-prototype: `foundWords[word]` is tested with `typeof … !==
      // 'undefined'`, so a plain object would report a hit for 'constructor'
      // and corrupt the count. Same class of bug as the rule stores.
      const foundWords = emptyRuleMap<FoundWord>();

      result.words = [];
      result.accumulator = 1 + wordScannerConfig.accumulator;

      let uniqueBadWordCount = 0;
      let totalBadWordCount = 0;

      for (const testWord of message.source.words) {
        const alreadyFound = foundWords[testWord];

        if (typeof alreadyFound !== 'undefined') {
          alreadyFound.count += 1;
          alreadyFound.score = alreadyFound.wordScore * alreadyFound.count;
          totalBadWordCount += 1;
        } else {
          const score = badWords.getScore(message.licence.language, testWord);

          // ⚠ `!== 0.0`, not `> 0`: a *negatively* scored word counts as a
          // find, contributes its negative score, and still advances the
          // accumulator. Preserved — it is how a word can pull a message
          // toward ham.
          if (score !== 0.0) {
            uniqueBadWordCount += 1;
            totalBadWordCount += 1;

            foundWords[testWord] = { testWord, wordScore: score, score, count: 1 };
          }
        }
      }

      result.baseScore = 0.0;
      result.score = 0.0;

      // ⚠ Insertion order is the scoring order, because each word takes the
      // accumulator's value at its turn. First-seen order is therefore part of
      // the result, not an implementation detail.
      for (const word of Object.keys(foundWords)) {
        const found = foundWords[word]!;

        result.baseScore += found.score;

        // ⚠ Incremented *before* the multiplication, so the first word is
        // already scored at 1.2 rather than 1.1. The phrase scanner increments
        // *after* — a real difference in the code, though both end up applying
        // 1.2 to their first match. See the note in `phrase-scanner.ts`.
        result.accumulator += wordScannerConfig.accumulator;
        result.score += found.score * result.accumulator;

        result.words.push({ word, score: found.score, count: found.count });
      }

      result.baseScore = round2(result.baseScore);
      result.score = round2(result.score);
      result.accumulator = round2(result.accumulator);

      if (uniqueBadWordCount === 0) {
        // ⚠ Overwrites the rounded 0.0 — a clean message earns a small credit
        // rather than scoring nothing.
        result.score = wordScannerConfig.cleanScore;
      } else if (uniqueBadWordCount === 1) {
        message.notes.push(`Found one unique bad word (total bad words=${totalBadWordCount})`);
      } else {
        message.notes.push(
          `Found ${uniqueBadWordCount} unique bad words (total bad words=${totalBadWordCount})`,
        );
      }
    },
  };
}
