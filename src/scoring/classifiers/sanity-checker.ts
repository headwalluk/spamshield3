/**
 * scoring/classifiers/sanity-checker.ts — scores the shape of a message, using no rules.
 *
 * ⚠ The length checks are one `else if` chain, so a message that is only a greeting isn't also scored as
 * short. The checks after them are independent.
 */

import { messageSanity } from '../config.js';
import type { LanguageBin } from '../tokeniser.js';
import type { ClassifierResult, ScoringMessage, SyncClassifier } from './types.js';

export interface SanityCheckerResult extends ClassifierResult {
  /** Every salutation the tokeniser peeled, copied through for the record. */
  foundSalutations: string[];
}

export const SANITY_CHECKER_SLUG = 'sanity-checker';

export function createSanityChecker(): SyncClassifier<SanityCheckerResult> {
  return {
    slug: SANITY_CHECKER_SLUG,

    scan(message: ScoringMessage, result: SanityCheckerResult): void {
      const { source } = message;

      result.foundSalutations = [...source.allSalutations];

      // ── Length and triviality ───────────────────────────────────────────
      // One chain, so exactly one of these can fire.
      if (source.salutation.length && source.salutation === source.sanitised) {
        // ⚠ The trailing space in this note is ss2's and is recorded against
        // the message. Do not trim it.
        message.notes.push(`Entire message is just a salutation `);
        result.score += messageSanity.wholeBodyIsSalutation;
      } else if (messageSanity.shortBodyWordThreshold <= 0) {
        // The short-body check is disabled by setting the threshold to zero.
      } else if (source.words.length >= messageSanity.shortBodyWordThreshold) {
        // Long enough to be a real enquiry.
      } else if (source.words.includes('test') || source.words.includes('testing')) {
        // ⚠ Scores **-30** — a large *credit*. Site owners test their own forms
        // constantly, and a two-word "test" message would otherwise be scored
        // as a short body and blocked. It only applies below the short-body
        // threshold, so a long message mentioning a test is unaffected.
        message.notes.push(`Looks like a test message`);
        result.score += messageSanity.testMessageScore;
      } else if (source.words.length === 0) {
        message.notes.push(`Message is empty`);
        result.score += messageSanity.shortBodyScore;
      } else if (source.words.length === 1) {
        message.notes.push(`Message only has one word in it`);
        result.score += messageSanity.shortBodyScore;
      } else {
        message.notes.push(`Message only has ${source.words.length} words in it`);
        result.score += messageSanity.shortBodyScore;
      }

      // ── Single-word gibberish ───────────────────────────────────────────
      // One unbroken word with at least two upper-case and two lower-case letters.
      // ⚠ Reads the raw body and splits on spaces only, so `Foo\nBar` is one word.
      if (source.raw.split(' ').length === 1) {
        const testWord = source.raw.trim().split(' ')[0];

        if (testWord && testWord.length > 4) {
          const uppercaseChars = (testWord.match(/[A-Z]/g) ?? []).length;
          const lowercaseChars = (testWord.match(/[a-z]/g) ?? []).length;

          if (uppercaseChars >= 2 && lowercaseChars >= 2) {
            message.notes.push(`Single word looks like gibberish`);
            result.score += messageSanity.oneJibberishWordScore;
          }
        }
      }

      // ── Bad salutation ──────────────────────────────────────────────────
      // The tokeniser totalled the score as it removed the greetings.
      // ⚠ Written as a negated chain because `NaN <= 0` and `NaN > 0` are both false.
      if (!source.salutation.length) {
        // No salutation was peeled.
      } else if (source.salutationScore <= 0.0) {
        // Peeled, but an ordinary greeting — no contribution.
      } else {
        if (source.allSalutations.length === 1) {
          message.notes.push(`Bad salutation, "${source.salutation}"`);
        } else {
          message.notes.push(`Bad salutations: "${source.allSalutations.join('", "')}"`);
        }

        result.score += source.salutationScore;
      }

      // ── Caller's script restriction ─────────────────────────────────────
      // A caller who only ever expects Latin script can say so, and a message
      // that is mostly Cyrillic or Bengali then scores. The threshold is a
      // fraction (0.2 = "at least 20% of the characters").
      if (message.scriptRestriction) {
        for (const languageSlug of Object.keys(message.scriptRestriction)) {
          const bin = (source.languages as Record<string, LanguageBin | undefined>)[languageSlug];

          // An unknown slug is ignored rather than treated as a violation —
          // this is untrusted caller input and typos must not block mail.
          if (!languageSlug || !bin) {
            continue;
          }

          // ⚠ ss2 wraps this in `parseFloat(…)`, which is a provable no-op on a
          // number: the default number→string conversion round-trips exactly.
          // The multiply-then-divide is kept as-is because *that* can shift the
          // last bit, and the result is compared with `>=`.
          const threshold = (100.0 * message.scriptRestriction[languageSlug]!) / 100.0;

          // ⚠ `percentage` is `undefined` for a message with no non-space
          // characters, and ss2 relies on `undefined >= threshold` being false.
          // Written out explicitly because TypeScript will not compare the two,
          // but the outcome is identical — an empty message never violates.
          if (bin.percentage !== undefined && bin.percentage >= threshold) {
            message.notes.push(`More than ${threshold * 100.0}% of the characters are ${bin.name}`);
            result.score += messageSanity.badScriptScore;
          }
        }
      }

      // ── Runs of a repeated word ─────────────────────────────────────────
      // Keyword stuffing: "loans loans loans loans". Only runs of *consecutive*
      // identical words count, and only words of at least `wordLength`.
      let previousWord = '';
      let maxRepeats = 0;
      let thisRepeats = 1;

      for (const testWord of source.words) {
        if (testWord.length < messageSanity.repeatedWords.wordLength) {
          // ⚠ A short word breaks the run but still becomes `previousWord`, so
          // a run of short words never accumulates however long it gets: "a a a
          // a a" scores nothing. Deliberate — short repeats are ordinary
          // English ("that that"), long ones are not.
          thisRepeats = 1;
        } else if (testWord !== previousWord) {
          thisRepeats = 1;
        } else {
          thisRepeats += 1;
          if (thisRepeats > maxRepeats) {
            maxRepeats = thisRepeats;
          }
        }

        previousWord = testWord;
      }

      // ⚠ `maxRepeats` counts the *occurrences* in the longest run, but it only
      // starts being written on the second one — so it is 0 for a message with
      // no repeat at all, and 4 means four occurrences in a row.
      if (maxRepeats >= messageSanity.repeatedWords.threshold) {
        message.notes.push(`Found a word repeated ${maxRepeats} times in a row`);
        result.score += messageSanity.repeatedWords.score;
      }
    },
  };
}
