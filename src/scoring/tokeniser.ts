/**
 * scoring/tokeniser.ts — turns text into the simplified form that rules are matched against.
 *
 * ⚠ Rules and messages both go through it, so any change here moves every score. Its output is pinned
 * against ss2's in `tests/tokeniser.test.ts`.
 */

import normalizeStrings from 'normalize-strings';

/** Matches when a character is a Unicode letter; anything else becomes a space. */
const LETTER = /^\p{L}/u;

/**
 * Lookalike characters, changed to the Latin letter before anything else is tested.
 *
 * ⚠ Not a general table. Adding to it changes scores.
 */
const EQUIVALENT_CHARS: Readonly<Record<string, string>> = {
  а: 'a', // U+0430 Cyrillic a
  е: 'e', // U+0435 Cyrillic ie
  о: 'o', // U+043E Cyrillic o
  р: 'p', // U+0440 Cyrillic er
  с: 'c', // U+0441 Cyrillic es
  у: 'y', // U+0443 Cyrillic u
  ѕ: 's', // U+0455 Cyrillic dze
  і: 'i', // U+0456 Cyrillic byelorussian-ukrainian i
  ԝ: 'w', // U+051D Cyrillic we
  ǃ: '!', // U+01C3 Latin letter retroflex click
  н: 'h', // U+043D Cyrillic en
  ι: 'i', // U+03B9 Greek iota
  à: 'a', // U+00E0 Latin a with grave
};

/** Per-script character tallies for a message. */
export interface LanguageBin {
  name: string;
  chars: string[];
  /**
   * Share of non-space characters in this script, rounded to 3dp.
   *
   * ⚠ Left `undefined` when the message has no non-space characters at all —
   * ss2 skipped the whole percentage pass in that case. The sanity-checker
   * relies on `undefined >= threshold` being false, so do not default it to 0.
   */
  percentage?: number;
}

export interface TokenisedMessage {
  /** The input, untouched. */
  raw: string;
  rawPadded: string;
  /** Diacritics folded, trimmed, lower-cased, caller hostname removed. */
  normalised: string;
  /** `normalised` with HTML tags and URLs replaced by spaces. */
  stripped: string;
  /** Fully canonicalised: homoglyphs folded, non-letters → space, collapsed. */
  sanitised: string;
  sanitisedPadded: string;
  /** `sanitised` with any leading salutations peeled off. */
  sanitisedWithoutSalutation: string;
  /** The peeled salutations joined with spaces (`''` when none matched). */
  salutation: string;
  allSalutations: string[];
  salutationScore: number;
  words: string[];
  nonSpaceCharacterCount: number;
  languages: Record<'latin' | 'cyrillic' | 'bengali' | 'nonLatin', LanguageBin>;
}

/**
 * The greetings the tokeniser removes.
 *
 * ⚠ `getSalutations()` must return the longest first, because the first match is taken.
 */
export interface SalutationLookup {
  getSalutations(): readonly string[];
  getScore(phrase: string): number;
}

/** A lookup that peels nothing — the default, and what rule canonicalisation uses. */
export const NO_SALUTATIONS: SalutationLookup = {
  getSalutations: () => [],
  getScore: () => 0,
};

export interface TokeniseOptions {
  /**
   * The calling site's hostname. Removed from the message before anything else,
   * so a site's own domain in a signature is not scored as a URL mention.
   */
  caller?: string | null;
  salutations?: SalutationLookup;
  /** True when canonicalising a *rule* rather than a message. */
  skipSalutations?: boolean;
}

function buildLanguageBins(): TokenisedMessage['languages'] {
  return {
    latin: { name: 'Latin', chars: [] },
    cyrillic: { name: 'Cyrillic', chars: [] },
    bengali: { name: 'Bengali', chars: [] },
    nonLatin: { name: 'non-Latin', chars: [] },
  };
}

/**
 * Tests for each script, applied after lookalikes are changed.
 *
 * ⚠ `nonLatin` is anything but an ASCII letter, so a Cyrillic letter counts as `cyrillic` too.
 */
const LANGUAGE_TESTS: Record<keyof TokenisedMessage['languages'], RegExp> = {
  latin: /[a-zA-Z]/u,
  cyrillic: /\p{Script=Cyrillic}/u,
  bengali: /\p{Script=Bengali}/u,
  nonLatin: /[^a-zA-Z]/u,
};

/**
 * Remove greetings from the start, one at a time, so "hi dear sir" takes several passes.
 * Each is matched with a space after it, so "hi" doesn't match "hint".
 */
function peelSalutations(
  sanitised: string,
  lookup: SalutationLookup,
): { found: string[]; score: number } {
  const candidates = lookup.getSalutations();
  const found: string[] = [];
  let score = 0;

  if (candidates.length === 0) return { found, score };

  const padded = `${sanitised} `;
  let startOffset = 0;
  let foundOnThisPass = 0;
  let pass = 0;

  while (pass === 0 || foundOnThisPass > 0) {
    foundOnThisPass = 0;

    for (const candidate of candidates) {
      const testSalutation = `${candidate} `;
      if (padded.substring(startOffset, startOffset + testSalutation.length) === testSalutation) {
        const phrase = testSalutation.trim();
        found.push(phrase);
        score += lookup.getScore(phrase);
        startOffset += testSalutation.length;
        foundOnThisPass += 1;
        break;
      }
    }

    pass += 1;
  }

  return { found, score };
}

/**
 * Canonicalise a message (or a rule) for scoring.
 *
 * Order matters and is ss2's: fold diacritics → trim → lower-case → remove the
 * caller hostname → fold homoglyphs and non-letters character by character →
 * collapse runs of spaces → peel salutations.
 */
export function tokenise(message: string, options: TokeniseOptions = {}): TokenisedMessage {
  const { caller = null, salutations = NO_SALUTATIONS, skipSalutations = false } = options;

  let normalised = normalizeStrings(message).trim().toLowerCase();
  if (caller) {
    normalised = normalised.replaceAll(caller.toLowerCase(), '');
  }

  const stripped = normalised
    .replace(/(<([^>]+)>)/gi, ' ')
    .toLowerCase()
    .replace(/(?:https?|ftp):\/\/[\n\S]+/g, ' ');

  const characters: string[] = [];
  const languages = buildLanguageBins();

  let wasLastCharacterASpace = false;
  let nonSpaceCharacterCount = 0;

  // ⚠ Reads UTF-16 code units, not code points, so characters such as 𝕳 drop out. A `for...of` loop would
  // keep them and change scores: `docs/parity.md` (*Scoring traps*).
  for (let index = 0; index < normalised.length; index += 1) {
    const original = normalised.charAt(index);
    let char = EQUIVALENT_CHARS[original] ?? original;

    if (!LETTER.test(char)) {
      char = ' ';
    }

    if (char === ' ') {
      if (!wasLastCharacterASpace) {
        characters.push(char);
      }
      wasLastCharacterASpace = true;
    } else {
      characters.push(char);
      wasLastCharacterASpace = false;

      for (const key of Object.keys(LANGUAGE_TESTS) as (keyof typeof LANGUAGE_TESTS)[]) {
        if (LANGUAGE_TESTS[key].test(char)) {
          languages[key].chars.push(char);
        }
      }

      nonSpaceCharacterCount += 1;
    }
  }

  if (nonSpaceCharacterCount > 0) {
    for (const bin of Object.values(languages)) {
      // ss2's rounding, kept exactly: round to a whole per-mille then scale.
      bin.percentage = Math.round((bin.chars.length * 1000.0) / nonSpaceCharacterCount) * 0.001;
    }
  }

  const sanitised = characters.join('').trim();
  let sanitisedWithoutSalutation = sanitised;
  let salutation = '';
  let allSalutations: string[] = [];
  let salutationScore = 0;

  if (!skipSalutations) {
    const peeled = peelSalutations(sanitised, salutations);
    allSalutations = peeled.found;
    salutationScore = peeled.score;

    if (allSalutations.length > 0) {
      salutation = allSalutations.join(' ');
      // Joining with single spaces yields one character less than was actually
      // consumed (each peel ate a trailing space), so this leaves a leading
      // space that trim() removes. ss2 relies on the same coincidence.
      sanitisedWithoutSalutation = sanitised.substring(salutation.length).trim();
    }
  }

  return {
    raw: message,
    rawPadded: ` ${message} `,
    normalised,
    stripped,
    sanitised,
    sanitisedPadded: ` ${sanitised} `,
    sanitisedWithoutSalutation,
    salutation,
    allSalutations,
    salutationScore,
    words: sanitised.split(' ').filter((word) => word),
    nonSpaceCharacterCount,
    languages,
  };
}
