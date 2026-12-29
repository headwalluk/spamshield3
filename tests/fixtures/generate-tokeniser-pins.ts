/**
 * Generate tests/fixtures/tokeniser-ss2-pins.json from ss2's own tokeniser.
 * Synthetic inputs only — no corpus rows, so the fixture carries no personal data.
 */
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ss2SourceDirectory = process.argv[2];
if (ss2SourceDirectory === undefined) {
  throw new Error('Usage: generate-tokeniser-pins.ts <spamshield2/src>');
}
const require = createRequire(join(resolve(ss2SourceDirectory), 'index.js'));
const ss2Tokeniser = require('./message-tokeniser.js');
const ss2Salutations = require('./lookups/salutations.js');

// A small synthetic salutation set, ordered longest-first exactly as ss2's
// reload query does. Enough to exercise stacking and longest-match-wins without
// copying the rule table into the repo.
const SALUTATIONS: { phrase: string; score: number }[] = [
  { phrase: 'good morning', score: 0.5 },
  { phrase: 'dear sir', score: 1.5 },
  { phrase: 'hello', score: 0 },
  { phrase: 'dear', score: 0.25 },
  { phrase: 'hi', score: 0.75 },
];

const phrases = SALUTATIONS.map((salutation) => salutation.phrase);
const metas: Record<string, { score: number }> = {};
for (const salutation of SALUTATIONS) metas[salutation.phrase] = { score: salutation.score };

ss2Salutations.allSalutations = phrases;
ss2Salutations.metas = metas;

const inputs: { label: string; message: string; caller: string | null }[] = [
  { label: 'empty string', message: '', caller: null },
  { label: 'whitespace only', message: '     ', caller: null },
  { label: 'single word', message: 'hello', caller: null },
  { label: 'diacritics folded', message: 'Café Ångström naïve à', caller: null },
  { label: 'cyrillic homoglyphs folded', message: 'раypal ѕесurity аlеrt ǃ', caller: null },
  { label: 'greek iota folded', message: 'ιnvoice attached', caller: null },
  { label: 'html tags stripped', message: '<p>Hello <b>there</b></p>', caller: null },
  { label: 'url stripped', message: 'visit https://example.com/path?x=1 now', caller: null },
  { label: 'ftp url stripped', message: 'ftp://files.example.com/a b', caller: null },
  { label: 'emoji dropped', message: 'hello 👋🏽 world 🎉', caller: null },
  { label: 'astral letters dropped', message: '𝕳𝖊𝖑𝖑𝖔 world', caller: null },
  { label: 'cyrillic body', message: 'привет как дела', caller: null },
  { label: 'bengali body', message: 'আমি ভালো আছি', caller: null },
  { label: 'mixed scripts', message: 'hello привет আমি 123', caller: null },
  { label: 'punctuation collapsed', message: '!!!  ???  ...  ---  hello', caller: null },
  { label: 'newlines and tabs', message: '\n\thello\r\n\tworld\n', caller: null },
  {
    label: 'caller hostname removed',
    message: 'contact us at example.com today',
    caller: 'example.com',
  },
  {
    label: 'caller removed case-insensitively',
    message: 'See EXAMPLE.COM now',
    caller: 'Example.com',
  },
  { label: 'salutation peeled', message: 'hi there I have an offer', caller: null },
  { label: 'stacked salutations peeled', message: 'hi dear sir please read this', caller: null },
  { label: 'longest salutation wins', message: 'dear sir madam hello', caller: null },
  { label: 'whole body is a salutation', message: 'hello', caller: null },
  { label: 'salutation lookalike not peeled', message: 'hint of a problem', caller: null },
  { label: 'salutation after spaces', message: '   dear sir   spaced   out   ', caller: null },
  { label: 'good morning stacked with dear', message: 'good morning dear friend', caller: null },
  { label: 'zero width characters', message: 'he​llo wor‍ld', caller: null },
  { label: 'non-breaking space', message: 'hello world', caller: null },
  { label: 'digits only', message: '12345 67890', caller: null },
  { label: 'punctuation only', message: '!!!', caller: null },
  { label: 'long single word', message: 'a'.repeat(120), caller: null },
];

const pins = inputs.map(({ label, message, caller }) => {
  const tokenised = ss2Tokeniser.tokenise(message, null, caller, false);
  return {
    label,
    message,
    caller,
    expected: {
      raw: tokenised.raw,
      rawPadded: tokenised.rawPadded,
      normalised: tokenised.normalised,
      stripped: tokenised.stripped,
      sanitised: tokenised.sanitised,
      sanitisedPadded: tokenised.sanitisedPadded,
      sanitisedWithoutSalutation: tokenised.sanitisedWithoutSalutation,
      salutation: tokenised.salutation,
      allSalutations: tokenised.allSalutations,
      salutationScore: tokenised.salutationScore,
      words: tokenised.words,
      nonSpaceCharacterCount: tokenised.nonSpaceCharacterCount,
      languages: {
        latin: {
          name: tokenised.languages.latin.name,
          chars: tokenised.languages.latin.chars,
          percentage: tokenised.languages.latin.percentage ?? null,
        },
        cyrillic: {
          name: tokenised.languages.cyrillic.name,
          chars: tokenised.languages.cyrillic.chars,
          percentage: tokenised.languages.cyrillic.percentage ?? null,
        },
        bengali: {
          name: tokenised.languages.bengali.name,
          chars: tokenised.languages.bengali.chars,
          percentage: tokenised.languages.bengali.percentage ?? null,
        },
        nonLatin: {
          name: tokenised.languages.nonLatin.name,
          chars: tokenised.languages.nonLatin.chars,
          percentage: tokenised.languages.nonLatin.percentage ?? null,
        },
      },
    },
  };
});

mkdirSync(new URL('.', import.meta.url).pathname, { recursive: true });
writeFileSync(
  new URL('tokeniser-ss2-pins.json', import.meta.url).pathname,
  `${JSON.stringify({ generatedFrom: 'spamshield2 v2.25.0 src/message-tokeniser.js', salutations: SALUTATIONS, pins }, null, 2)}\n`,
);
console.log(`Wrote ${pins.length} pins`);
