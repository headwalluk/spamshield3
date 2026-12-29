/**
 * scoring/classifiers/regex-tester.ts — runs the operator's regular-expression rules.
 *
 * A rule can test the fields, the tokenised body, the raw body, or any mix of them.
 * ⚠ It scores once per match, not once per rule.
 */

import type { RegexTestsLookup } from '../lookups.js';
import {
  round2,
  type ClassifierResult,
  type ScoringMessage,
  type SyncClassifier,
} from './types.js';

export interface RegexTesterResult extends ClassifierResult {
  /**
   * One entry per rule that reached its required number of matches.
   *
   * ⚠ `score` is the rule's own score, not what it added. In the URL scanner it is the total.
   */
  regexes: { name: string; score: number; count: number }[];
}

export const REGEX_TESTER_SLUG = 'regex-tester';

export function createRegexTester(regexTests: RegexTestsLookup): SyncClassifier<RegexTesterResult> {
  return {
    slug: REGEX_TESTER_SLUG,

    scan(message: ScoringMessage, result: RegexTesterResult): void {
      result.regexes = [];

      const allTests = regexTests.getTests();
      let testHitCount = 0;

      // ⚠ Named for match count but accumulates **score** — ss2 changed what it
      // summed and left the name (and the note text it feeds) behind. Preserved
      // because the note is recorded against the message.
      let totalRegexMatches = 0;

      for (const name of Object.keys(allTests)) {
        const regexMeta = allTests[name]!;

        // Each rule assembles its own haystack from the parts it opted into.
        // The three sections are concatenated with no separator between the
        // sanitised and raw bodies, so a pattern can in principle match across
        // the join. That is ss2's behaviour and rules were tuned against it.
        let body = '';

        if (regexMeta.scanFields) {
          for (const fieldName of Object.keys(message.fields)) {
            body += ` ${message.fields[fieldName]!.toLowerCase()} `;
          }
        }

        if (regexMeta.scanMessageSanitised) {
          body += message.source.sanitised;
        }

        if (regexMeta.scanMessageRaw) {
          body += message.source.rawPadded;
        }

        // A rule that opted into nothing — or into fields on a submission that
        // had none — is skipped rather than matched against an empty string.
        if (body.length === 0) {
          continue;
        }

        // ⚠ `matchAll` works on a copy. The patterns are shared between requests, so `.test()` or `.exec()` would
        // leave `lastIndex` set for the next one.
        const matches = [...body.matchAll(regexMeta.regex)];

        if (matches.length >= regexMeta.requiredMatchCount) {
          result.regexes.push({
            name,
            score: round2(regexMeta.score),
            count: matches.length,
          });

          result.score += matches.length * regexMeta.score;
          totalRegexMatches += matches.length * regexMeta.score;
          testHitCount += 1;
        }
      }

      // ⚠ `totalRegexMatches` is an unrounded float sum, and the note prints it
      // verbatim — so a note can read `total regex matches=1.5000000000000002`.
      // ss2 does the same; the notes are recorded, so do not tidy this.
      if (testHitCount === 1) {
        message.notes.push(`Found one regex hit (total regex matches=${totalRegexMatches})`);
      } else if (testHitCount > 1) {
        message.notes.push(
          `Found ${testHitCount} regex hits (total regex matches=${totalRegexMatches})`,
        );
      }
    },
  };
}
