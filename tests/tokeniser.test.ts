/**
 * Tokeniser tests, against output frozen from Spam Shield 2's own tokeniser.
 *
 * ⚠ If one fails, fix the tokeniser. Don't regenerate the fixture to match.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { tokenise, NO_SALUTATIONS, type SalutationLookup } from '../src/scoring/tokeniser.js';

const here = dirname(fileURLToPath(import.meta.url));

interface Pin {
  label: string;
  message: string;
  caller: string | null;
  expected: Record<string, unknown> & {
    languages: Record<string, { name: string; chars: string[]; percentage: number | null }>;
  };
}

const fixture = JSON.parse(
  readFileSync(resolve(here, 'fixtures', 'tokeniser-ss2-pins.json'), 'utf8'),
) as { salutations: { phrase: string; score: number }[]; pins: Pin[] };

// Longest-first, exactly as ss2's reload query (ORDER BY LENGTH(phrase) DESC)
// delivers them — the peeling loop takes the first match, so this ordering is
// what makes it longest-match-wins.
const phrases = fixture.salutations.map((salutation) => salutation.phrase);
const scores = new Map(
  fixture.salutations.map((salutation) => [salutation.phrase, salutation.score]),
);

const lookup: SalutationLookup = {
  getSalutations: () => phrases,
  getScore: (phrase) => scores.get(phrase) ?? 0,
};

const SCALAR_FIELDS = [
  'raw',
  'rawPadded',
  'normalised',
  'stripped',
  'sanitised',
  'sanitisedPadded',
  'sanitisedWithoutSalutation',
  'salutation',
  'allSalutations',
  'salutationScore',
  'words',
  'nonSpaceCharacterCount',
] as const;

describe('tokeniser parity with ss2', () => {
  it('has pins to check', () => {
    expect(fixture.pins.length).toBeGreaterThan(20);
  });

  describe.each(fixture.pins)('$label', (pin) => {
    const actual = tokenise(pin.message, { caller: pin.caller, salutations: lookup });

    it.each(SCALAR_FIELDS)('matches ss2 on %s', (field) => {
      expect(actual[field]).toEqual(pin.expected[field]);
    });

    it('matches ss2 on the per-script character bins', () => {
      for (const [key, expected] of Object.entries(pin.expected.languages)) {
        const bin = actual.languages[key as keyof typeof actual.languages];

        expect(bin.name).toBe(expected.name);
        expect(bin.chars).toEqual(expected.chars);
        // The fixture stores ss2's `undefined` percentage as null (JSON has no
        // undefined). An empty message leaves it unset, which the sanity-checker
        // depends on — `undefined >= threshold` is false.
        expect(bin.percentage ?? null).toEqual(expected.percentage);
      }
    });
  });
});

describe('tokeniser behaviours worth stating outright', () => {
  it('leaves script percentages undefined when there are no characters to count', () => {
    const result = tokenise('   ', { salutations: lookup });

    expect(result.nonSpaceCharacterCount).toBe(0);
    expect(result.languages.latin.percentage).toBeUndefined();
    expect(result.languages.nonLatin.percentage).toBeUndefined();
  });

  it('counts a Cyrillic character as both cyrillic and nonLatin', () => {
    // The bins deliberately overlap: nonLatin is [^a-zA-Z], the complement of
    // ASCII letters, not a script. The sanity-checker's "% non-Latin" note
    // depends on that.
    const result = tokenise('пп', { salutations: lookup });

    expect(result.languages.cyrillic.percentage).toBe(1);
    expect(result.languages.nonLatin.percentage).toBe(1);
    expect(result.languages.latin.percentage).toBe(0);
  });

  it('peels nothing when salutations are skipped, as rule canonicalisation does', () => {
    // Rules are tokenised with skipSalutations = true, so a rule that happens to
    // start with "dear" keeps it — otherwise the rule would never match.
    const result = tokenise('dear sir special offer', {
      salutations: lookup,
      skipSalutations: true,
    });

    expect(result.sanitisedWithoutSalutation).toBe('dear sir special offer');
    expect(result.allSalutations).toEqual([]);
    expect(result.salutationScore).toBe(0);
  });

  it('peels nothing with the default empty lookup', () => {
    const result = tokenise('hi there', { salutations: NO_SALUTATIONS });

    expect(result.sanitisedWithoutSalutation).toBe('hi there');
  });

  it('folds homoglyphs before deciding what is a letter', () => {
    // ǃ (U+01C3) is a Unicode *letter*, so it would survive the letter test; the
    // fold to '!' happens first, and '!' is then replaced by a space.
    expect(tokenise('aǃb', { salutations: lookup }).sanitised).toBe('a b');
  });
});
