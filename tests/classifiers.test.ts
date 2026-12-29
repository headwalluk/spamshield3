/**
 * Classifier tests. The expected scores came from Spam Shield 2's recorded results, not from this code.
 */

import type {
  BadFieldsLookup,
  BadOpeningPhrasesLookup,
  BadPhrasesLookup,
  BadWebHostsLookup,
  BadWholeMessagesLookup,
  BadWordsLookup,
  RegexTest,
  RegexTestsLookup,
  TrustedWebHostsLookup,
} from '../src/scoring/lookups.js';
import type { ScoringMessage } from '../src/scoring/classifiers/types.js';
import type { TokenisedMessage } from '../src/scoring/tokeniser.js';
import {
  createWordScanner,
  type WordScannerResult,
} from '../src/scoring/classifiers/word-scanner.js';
import {
  createPhraseScanner,
  type PhraseScannerResult,
} from '../src/scoring/classifiers/phrase-scanner.js';
import {
  createOpeningPhraseScanner,
  type OpeningPhraseScannerResult,
} from '../src/scoring/classifiers/opening-phrase-scanner.js';
import { createWholeMessageChecker } from '../src/scoring/classifiers/whole-message-checker.js';
import { createUnenrichedSender } from '../src/scoring/message-checker.js';
import {
  createBadFieldsChecker,
  type BadFieldsResult,
} from '../src/scoring/classifiers/bad-fields.js';
import { createHintsProcessor } from '../src/scoring/classifiers/hints-processor.js';
import {
  createRegexTester,
  type RegexTesterResult,
} from '../src/scoring/classifiers/regex-tester.js';
import {
  createSanityChecker,
  type SanityCheckerResult,
} from '../src/scoring/classifiers/sanity-checker.js';
import {
  createSuspiciousEmailAddressScanner,
  type SuspiciousEmailAddressResult,
} from '../src/scoring/classifiers/suspicious-email-address-scanner.js';
import { createUrlScanner, type UrlScannerResult } from '../src/scoring/classifiers/url-scanner.js';

/** Build the parts of the tokeniser output the classifiers read. */
function messageFor(
  sanitised: string,
  overrides: Partial<ScoringMessage> = {},
  sourceOverrides: Partial<TokenisedMessage> = {},
): ScoringMessage {
  return {
    source: {
      raw: sanitised,
      rawPadded: ` ${sanitised} `,
      sanitised,
      sanitisedPadded: ` ${sanitised} `,
      sanitisedWithoutSalutation: sanitised,
      salutation: '',
      allSalutations: [],
      salutationScore: 0,
      words: sanitised.split(' ').filter((word) => word),
      ...sourceOverrides,
    } as TokenisedMessage,
    licence: { language: 'en' },
    fields: {},
    sender: createUnenrichedSender(undefined),
    notes: [],
    ...overrides,
  };
}

/**
 * Build a rule map with no prototype, as the real lookups do. A plain `{}` would find a function under
 * `constructor`.
 */
function ruleMap<Value>(rules: Record<string, Value>): Record<string, Value> {
  return Object.assign(Object.create(null) as Record<string, Value>, rules);
}

const wordsFrom = (scores: Record<string, number>): BadWordsLookup => {
  const rules = ruleMap(scores);
  return { getScore: (_language, word) => (word ? (rules[word] ?? 0) : 0) };
};

describe('word-scanner', () => {
  const scanner = createWordScanner(wordsFrom({ viagra: 2, casino: 4, free: -1 }));

  const scan = (sanitised: string): { result: WordScannerResult; message: ScoringMessage } => {
    const message = messageFor(sanitised);
    const result = { score: 0 } as WordScannerResult;
    scanner.scan(message, result);
    return { result, message };
  };

  it('credits a clean message rather than scoring it zero', () => {
    const { result, message } = scan('hello i would like a quote please');

    expect(result.score).toBe(-0.1);
    expect(result.words).toEqual([]);
    expect(message.notes).toEqual([]);
  });

  it('escalates the accumulator per DISTINCT word, starting at 1.2', () => {
    // Corpus-verified shape: two distinct words end at accumulator 1.3, and the
    // first word is scored at 1.2 — 1.1 initial, incremented before use.
    const { result } = scan('buy viagra at the casino');

    expect(result.accumulator).toBe(1.3);
    expect(result.baseScore).toBe(6); // 2 + 4, unaccumulated
    expect(result.score).toBe(7.6); // 2*1.2 + 4*1.3
  });

  it('multiplies a repeated word by its count without advancing the accumulator', () => {
    const { result, message } = scan('viagra viagra viagra');

    expect(result.words).toEqual([{ word: 'viagra', score: 6, count: 3 }]);
    expect(result.accumulator).toBe(1.2); // one distinct word only
    expect(result.score).toBe(7.2); // (2*3) * 1.2
    expect(message.notes).toEqual(['Found one unique bad word (total bad words=3)']);
  });

  it('treats a negatively scored word as a find, not as absent', () => {
    // The guard is `!== 0.0`, so a negative word counts toward uniqueness and
    // pulls the score down. This is how a word can push a message toward ham.
    const { result, message } = scan('free consultation');

    expect(result.words).toEqual([{ word: 'free', score: -1, count: 1 }]);
    expect(result.score).toBe(-1.2); // -1 * 1.2, NOT the -0.1 clean score
    expect(message.notes).toEqual(['Found one unique bad word (total bad words=1)']);
  });

  it('reports distinct and total counts separately', () => {
    const { message } = scan('viagra casino viagra');

    expect(message.notes).toEqual(['Found 2 unique bad words (total bad words=3)']);
  });

  it('does not treat a prototype key as a bad word', () => {
    // The body is lower-cased by the tokeniser, so 'constructor' is the
    // reachable key — and an ordinary English word. Before the null-prototype
    // stores this produced a NaN total and forced the message to Neutral.
    const { result } = scan('we need a constructor for the extension');

    expect(result.score).toBe(-0.1);
    expect(result.words).toEqual([]);
  });
});

describe('phrase-scanner', () => {
  const phrases: BadPhrasesLookup = {
    getAll: () => [
      { phrase: 'buy now', paddedPhrase: ' buy now ', score: 0.5 },
      { phrase: 'limited offer', paddedPhrase: ' limited offer ', score: 1 },
    ],
  };
  const scanner = createPhraseScanner(phrases);

  const scan = (sanitised: string): { result: PhraseScannerResult; message: ScoringMessage } => {
    const message = messageFor(sanitised);
    const result = { score: 0 } as PhraseScannerResult;
    scanner.scan(message, result);
    return { result, message };
  };

  it('credits a clean message', () => {
    const { result } = scan('please send me a quote');

    expect(result.score).toBe(-0.1);
    expect(result.accumulator).toBe(1.2);
  });

  it('starts at the same 1.2 as the word scanner but escalates twice as fast', () => {
    // Corpus-verified: the accumulator is applied BEFORE being incremented here
    // and AFTER in the word scanner, but the different initial values make both
    // apply 1.2 first. They diverge from the second match on: 1.4 here, 1.3
    // there.
    const { result } = scan('buy now this is a limited offer');

    expect(result.phrases).toEqual([
      { phrase: 'buy now', score: 0.6, count: 1 }, // 0.5 * 1 * 1.2
      { phrase: 'limited offer', score: 1.4, count: 1 }, // 1 * 1 * 1.4
    ]);
    expect(result.score).toBe(2);
    expect(result.accumulator).toBe(1.6);
  });

  it('multiplies by occurrence count within a single accumulator step', () => {
    const { result, message } = scan('buy now or buy now again');

    expect(result.phrases).toEqual([{ phrase: 'buy now', score: 1.2, count: 2 }]);
    expect(result.accumulator).toBe(1.4);
    expect(message.notes).toEqual(['Found one bad phrase (total instances=2)']);
  });

  it('does not count overlapping occurrences, because matching splits on the padded phrase', () => {
    const overlapping: BadPhrasesLookup = {
      getAll: () => [{ phrase: 'a a', paddedPhrase: ' a a ', score: 1 }],
    };
    const message = messageFor('a a a');
    const result = { score: 0 } as PhraseScannerResult;
    createPhraseScanner(overlapping).scan(message, result);

    // ' a a ' appears twice by eye; the shared space means split sees one.
    expect(result.phrases).toEqual([{ phrase: 'a a', score: 1.2, count: 1 }]);
  });

  it('matches whole words only, thanks to the padding', () => {
    const { result } = scan('i went to lathe keyboard shop');

    expect(result.phrases).toEqual([]);
    expect(result.score).toBe(-0.1);
  });
});

describe('opening-phrase-scanner', () => {
  const openings: BadOpeningPhrasesLookup = {
    getAll: () => [
      { phrase: 'hello dear friend', score: 3, ignoreSalutation: false },
      { phrase: 'dear sir', score: 2, ignoreSalutation: true },
      { phrase: 'hello', score: 1, ignoreSalutation: false },
    ],
  };
  const scanner = createOpeningPhraseScanner(openings);

  const scan = (
    sanitisedWithoutSalutation: string,
    sanitised = sanitisedWithoutSalutation,
  ): { result: OpeningPhraseScannerResult; message: ScoringMessage } => {
    const message = messageFor(sanitised);
    message.source = {
      ...message.source,
      sanitisedWithoutSalutation,
    } as TokenisedMessage;
    const result = { score: 0 } as OpeningPhraseScannerResult;
    scanner.scan(message, result);
    return { result, message };
  };

  it('scores the longest matching opening and stops there', () => {
    // Rules arrive longest-first, so the specific phrase wins over 'hello'.
    const { result, message } = scan('hello dear friend i have an offer');

    expect(result.phrase).toBe('hello dear friend');
    expect(result.score).toBe(3);
    expect(message.notes).toEqual(['Found a known bad opening phrase']);
  });

  it('requires the phrase to be FOLLOWED by something', () => {
    // The match appends a trailing space, so a message that is exactly the
    // phrase does not match here — whole-message-checker covers that case.
    const { result } = scan('hello');

    expect(result.phrase).toBe('');
    expect(result.score).toBe(0);
  });

  it('gives ignoreSalutation rules a second chance against the unpeeled body', () => {
    // Salutation-stripped body starts with 'i have', so the first test fails;
    // the rule is flagged, so the body WITH its salutation is tried and hits.
    const { result, message } = scan('i have an offer', 'dear sir i have an offer');

    expect(result.phrase).toBe('dear sir');
    expect(result.score).toBe(2);
    expect(message.notes).toEqual(['Found a known bad opening phrase (ignoring the salutation)']);
  });

  it('does not give unflagged rules that second chance', () => {
    const { result } = scan('an offer', 'hello an offer');

    expect(result.phrase).toBe('');
    expect(result.score).toBe(0);
  });

  it('scores nothing when the phrase appears mid-message', () => {
    const { result } = scan('i just wanted to say hello there');

    expect(result.phrase).toBe('');
    expect(result.score).toBe(0);
  });
});

describe('whole-message-checker', () => {
  const messages: BadWholeMessagesLookup = {
    getAll: () => [
      { sanitised: 'buy cheap watches at our store', score: 10 },
      { sanitised: 'buy cheap watches', score: 8 },
    ],
  };
  const scanner = createWholeMessageChecker(messages);

  const scan = (sanitised: string): { score: number; message: ScoringMessage } => {
    const message = messageFor(sanitised);
    const result = { score: 0 };
    scanner.scan(message, result);
    return { score: result.score, message };
  };

  it('scores an exact match on the whole canonicalised body', () => {
    const { score, message } = scan('buy cheap watches at our store');

    expect(score).toBe(10);
    expect(message.notes).toEqual(['Message body is an exact match for a known bad message']);
  });

  it('does not match a partial body', () => {
    expect(scan('buy cheap watches at our store today').score).toBe(0);
    expect(scan('please buy cheap watches').score).toBe(0);
  });

  it('compares against the body INCLUDING its salutation', () => {
    const message = messageFor('dear sir buy cheap watches');
    message.source = {
      ...message.source,
      sanitisedWithoutSalutation: 'buy cheap watches',
    } as TokenisedMessage;
    const result = { score: 0 };
    scanner.scan(message, result);

    // The salutation is part of the comparison, so this is a different message.
    expect(result.score).toBe(0);
  });

  it('⚠ an empty rule matches an empty body — keep empty rules out of the table', () => {
    // bad_whole_messages does not drop rows that canonicalise to nothing,
    // so a punctuation-only rule becomes a rule that matches every empty
    // submission. Pinned so the hazard is visible rather than latent.
    const withEmpty: BadWholeMessagesLookup = { getAll: () => [{ sanitised: '', score: 5 }] };
    const message = messageFor('');
    const result = { score: 0 };
    createWholeMessageChecker(withEmpty).scan(message, result);

    expect(result.score).toBe(5);
  });
});

describe('bad-fields', () => {
  const fields: BadFieldsLookup = {
    getValues: () => [],
    getAll: () =>
      ruleMap({
        'spam@example.com': { score: 20 },
        Xrumer: { score: 5 },
      }),
  };
  const scanner = createBadFieldsChecker(fields);

  const scan = (
    submitted: Record<string, string>,
  ): { result: BadFieldsResult; notes: string[] } => {
    const message = messageFor('hello', { fields: submitted });
    const result = { score: 0 } as BadFieldsResult;
    scanner.scan(message, result);
    return { result, notes: message.notes };
  };

  it('matches on the value regardless of the field name', () => {
    const { result } = scan({ reply_to: 'spam@example.com' });

    expect(result.score).toBe(20);
    expect(result.badFields).toEqual([{ value: 'spam@example.com', score: 20 }]);
  });

  it('sums every matching field', () => {
    const { result, notes } = scan({ email: 'spam@example.com', name: 'Xrumer' });

    expect(result.score).toBe(25);
    expect(notes).toEqual(['Found 2 known bad fields']);
  });

  it('is case-sensitive — field values are not canonicalised', () => {
    expect(scan({ name: 'xrumer' }).result.score).toBe(0);
    expect(scan({ name: 'Xrumer' }).result.score).toBe(5);
  });

  it('scores nothing, and adds no note, when there are no fields', () => {
    const { result, notes } = scan({});

    expect(result.score).toBe(0);
    expect(result.badFields).toEqual([]);
    expect(notes).toEqual([]);
  });

  it('does not match a prototype key supplied as a field value', () => {
    // Field values are attacker-controlled and never lower-cased, so this was
    // the trivial bypass: `allBadFields['toString'].score` is undefined, making
    // the whole message score NaN and forcing a Neutral verdict.
    const { result } = scan({
      a: 'toString',
      b: 'constructor',
      c: 'valueOf',
      d: 'hasOwnProperty',
      e: '__proto__',
    });

    expect(result.score).toBe(0);
    expect(result.badFields).toEqual([]);
    expect(Number.isNaN(result.score)).toBe(false);
  });
});

describe('hints-processor', () => {
  const scanner = createHintsProcessor();

  const scan = (submitted: Record<string, string>): { score: number; notes: string[] } => {
    const message = messageFor('hello', { fields: submitted });
    const result = { score: 0 };
    scanner.scan(message, result);
    return { score: result.score, notes: message.notes };
  };

  it('forces a spam verdict when the caller asks for one', () => {
    const { score, notes } = scan({ 'spam-shield-hints': 'force-to-spam' });

    // 100, against a spam threshold of 2.9 — no other classifier can offset it.
    expect(score).toBe(100);
    expect(notes).toEqual(['The caller suggests this message is spam']);
  });

  it('reads the hint from a comma-separated list, ignoring unknown entries', () => {
    expect(scan({ 'spam-shield-hints': 'set-by-user,force-to-spam,nonsense' }).score).toBe(100);
  });

  it('does nothing for set-by-user on its own', () => {
    // ss2 recognises the hint and assigns the result to a variable it never
    // reads. Pinned so nobody "restores" behaviour that never existed.
    const { score, notes } = scan({ 'spam-shield-hints': 'set-by-user' });

    expect(score).toBe(0);
    expect(notes).toEqual([]);
  });

  it('applies the score once per occurrence, not once per message', () => {
    expect(scan({ 'spam-shield-hints': 'force-to-spam,force-to-spam' }).score).toBe(200);
  });

  it('only reads the reserved field name', () => {
    expect(scan({ hints: 'force-to-spam', message: 'force-to-spam' }).score).toBe(0);
  });
});

describe('regex-tester', () => {
  /** Compiled once, as the real lookup does — that is the point of the pins. */
  const testsFrom = (tests: Record<string, Partial<RegexTest>>): RegexTestsLookup => {
    const compiled: Record<string, RegexTest> = {};
    for (const name of Object.keys(tests)) {
      compiled[name] = {
        rawExpression: '',
        regex: /never/g,
        score: 1,
        requiredMatchCount: 1,
        scanFields: false,
        scanMessageSanitised: true,
        scanMessageRaw: false,
        ...tests[name],
      };
    }
    return { getTests: () => compiled };
  };

  const scan = (
    lookup: RegexTestsLookup,
    sanitised: string,
    overrides: Partial<ScoringMessage> = {},
  ): { result: RegexTesterResult; notes: string[] } => {
    const message = messageFor(sanitised, overrides);
    const result = { score: 0 } as RegexTesterResult;
    createRegexTester(lookup).scan(message, result);
    return { result, notes: message.notes };
  };

  it('scores once per match, not once per rule', () => {
    const lookup = testsFrom({ loans: { regex: /loan/g, score: 0.5 } });
    const { result } = scan(lookup, 'loan loan loan');

    expect(result.score).toBe(1.5);
    // ⚠ The recorded `score` is the *rule's* score, not the contribution.
    expect(result.regexes).toEqual([{ name: 'loans', score: 0.5, count: 3 }]);
  });

  it('stays silent until the required match count is reached', () => {
    const lookup = testsFrom({ pair: { regex: /loan/g, score: 2, requiredMatchCount: 2 } });

    expect(scan(lookup, 'one loan only').result.score).toBe(0);
    expect(scan(lookup, 'loan and loan').result.score).toBe(4);
  });

  it('gives the same answer when a shared g-flagged pattern is reused', () => {
    // The parity trap. Patterns are compiled once per reload and shared across
    // every request, so a stateful `.test()`/`.exec()` would leave `lastIndex`
    // set and make the second scan disagree with the first.
    const lookup = testsFrom({ loans: { regex: /loan/g, score: 0.5 } });

    const first = scan(lookup, 'loan loan loan').result;
    const second = scan(lookup, 'loan loan loan').result;
    const third = scan(lookup, 'loan loan loan').result;

    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(lookup.getTests()['loans']!.regex.lastIndex).toBe(0);
  });

  it('skips a rule whose chosen haystack is empty', () => {
    // Fields-only rule on a submission with no fields: no body, so no match
    // attempt at all rather than a match against ''.
    const lookup = testsFrom({
      fieldsOnly: { regex: / +/g, scanFields: true, scanMessageSanitised: false },
    });

    // No fields at all: the haystack is '', so the rule is never run.
    expect(scan(lookup, 'anything').result.regexes).toHaveLength(0);

    // One empty field still pads to '  ', which is a haystack, so it is run.
    expect(scan(lookup, 'anything', { fields: { a: '' } }).result.regexes).toHaveLength(1);
  });

  it('lower-cases field values but not the message body', () => {
    const lookup = testsFrom({
      upper: { regex: /ACME/g, scanFields: true, scanMessageSanitised: false },
    });

    expect(scan(lookup, 'x', { fields: { company: 'ACME' } }).result.score).toBe(0);
  });

  it('reports the running score in the note, floating-point artefacts included', () => {
    const lookup = testsFrom({
      a: { regex: /a/g, score: 0.1 },
      b: { regex: /b/g, score: 0.2 },
    });
    const { notes } = scan(lookup, 'a b');

    // ⚠ `totalRegexMatches` sums *score* despite its name, and is printed
    // unrounded: 0.1 + 0.2 is 0.30000000000000004.
    expect(notes).toEqual(['Found 2 regex hits (total regex matches=0.30000000000000004)']);
  });
});

describe('sanity-checker', () => {
  const scanner = createSanityChecker();

  const scan = (
    sanitised: string,
    overrides: Partial<ScoringMessage> = {},
    sourceOverrides: Partial<TokenisedMessage> = {},
  ): { result: SanityCheckerResult; notes: string[] } => {
    const message = messageFor(sanitised, overrides, sourceOverrides);
    const result = { score: 0 } as SanityCheckerResult;
    scanner.scan(message, result);
    return { result, notes: message.notes };
  };

  it('scores a message that is nothing but a greeting', () => {
    const { result, notes } = scan('dear sir', {}, { salutation: 'dear sir' });

    expect(result.score).toBe(4);
    // ⚠ ss2's trailing space. It is recorded against the message.
    expect(notes).toEqual(['Entire message is just a salutation ']);
  });

  it('scores a short body, and names the count', () => {
    expect(scan('please call').notes).toEqual(['Message only has 2 words in it']);
    expect(scan('please call').result.score).toBe(2.5);
    expect(scan('hello').notes).toEqual(['Message only has one word in it']);
    expect(scan('').notes).toEqual(['Message is empty']);
  });

  it('leaves a message at or above the word threshold alone', () => {
    const { result, notes } = scan('please send me a quote');

    expect(result.score).toBe(0);
    expect(notes).toEqual([]);
  });

  it('credits a short test message instead of penalising it', () => {
    // -30, which swamps everything: site owners test their own forms and must
    // not be blocked for it.
    const { result, notes } = scan('test');

    expect(result.score).toBe(-30);
    expect(notes).toEqual(['Looks like a test message']);
  });

  it('only forgives a test message while it is short', () => {
    const { result } = scan('this is a test of the contact form');

    expect(result.score).toBe(0);
  });

  it('scores a single mixed-case word as gibberish', () => {
    const { result, notes } = scan('xKdIeu');

    // 2.5 short body + 4 gibberish — the two checks are independent.
    expect(result.score).toBe(6.5);
    expect(notes).toEqual(['Message only has one word in it', 'Single word looks like gibberish']);
  });

  it('needs both cases, and more than four characters, to call it gibberish', () => {
    expect(scan('aBcd').notes).not.toContain('Single word looks like gibberish');
    expect(scan('alllowercase').notes).not.toContain('Single word looks like gibberish');
    expect(scan('ALLUPPERCASE').notes).not.toContain('Single word looks like gibberish');
  });

  it('treats a newline-separated raw body as a single word', () => {
    // ⚠ The check splits on a literal space, not on whitespace, so this is one
    // "word" to the gibberish test even though it reads as two.
    const { notes } = scan('xKdIeu', {}, { raw: 'xKdIeu\nqWeRty' });

    expect(notes).toContain('Single word looks like gibberish');
  });

  it('reports one bad salutation differently from several', () => {
    const single = scan(
      'dear sir please read',
      {},
      {
        salutation: 'dear sir',
        allSalutations: ['dear sir'],
        salutationScore: 1.5,
      },
    );
    expect(single.result.score).toBe(1.5);
    expect(single.notes).toEqual(['Bad salutation, "dear sir"']);

    const several = scan(
      'hi dear sir please read',
      {},
      {
        salutation: 'hi dear sir',
        allSalutations: ['hi', 'dear sir'],
        salutationScore: 2,
      },
    );
    expect(several.notes).toEqual(['Bad salutations: "hi", "dear sir"']);
  });

  it('ignores a salutation that scores zero or less', () => {
    const { result, notes } = scan(
      'hello there please read',
      {},
      {
        salutation: 'hello',
        allSalutations: ['hello'],
        salutationScore: 0,
      },
    );

    expect(result.score).toBe(0);
    expect(notes).toEqual([]);
  });

  it('scores a run of a repeated long word', () => {
    const { result, notes } = scan('loans loans loans loans please');

    expect(result.score).toBe(5);
    expect(notes).toEqual(['Found a word repeated 4 times in a row']);
  });

  it('never counts a run of short words, however long', () => {
    // ⚠ A short word resets the counter but still becomes the previous word, so
    // the run can never accumulate. Deliberate: "that that" is ordinary English.
    const { result } = scan('la la la la la la la la please');

    expect(result.score).toBe(0);
  });

  it('needs the repeats to be consecutive', () => {
    expect(scan('loans and loans and loans and loans').result.score).toBe(0);
  });

  it('scores a script the caller has asked to refuse', () => {
    const { result, notes } = scan(
      'a message with cyrillic in it',
      { scriptRestriction: { nonLatin: 0.2 } },
      { languages: { nonLatin: { name: 'non-Latin', chars: [], percentage: 0.35 } } as never },
    );

    expect(result.score).toBe(4);
    expect(notes).toEqual(['More than 20% of the characters are non-Latin']);
  });

  it('applies the restriction at the threshold, not above it', () => {
    const atThreshold = scan(
      'a message with cyrillic in it',
      { scriptRestriction: { nonLatin: 0.2 } },
      { languages: { nonLatin: { name: 'non-Latin', chars: [], percentage: 0.2 } } as never },
    );
    expect(atThreshold.result.score).toBe(4);

    const below = scan(
      'a message with cyrillic in it',
      { scriptRestriction: { nonLatin: 0.2 } },
      { languages: { nonLatin: { name: 'non-Latin', chars: [], percentage: 0.199 } } as never },
    );
    expect(below.result.score).toBe(0);
  });

  it('ignores an unknown script slug and an unmeasured percentage', () => {
    // Both are untrusted caller input or an empty message; neither may block mail.
    const unknownSlug = scan(
      'a message with cyrillic in it',
      { scriptRestriction: { klingon: 0.1 } },
      { languages: { nonLatin: { name: 'non-Latin', chars: [], percentage: 1 } } as never },
    );
    expect(unknownSlug.result.score).toBe(0);

    const unmeasured = scan(
      'a message with cyrillic in it',
      { scriptRestriction: { nonLatin: 0.2 } },
      { languages: { nonLatin: { name: 'non-Latin', chars: [] } } as never },
    );
    expect(unmeasured.result.score).toBe(0);
  });

  it('copies the peeled salutations through to the result', () => {
    const { result } = scan('hi there please read', {}, { allSalutations: ['hi'] });

    expect(result.foundSalutations).toEqual(['hi']);
  });
});

describe('url-scanner', () => {
  const badWebHosts = (
    scores: Record<string, number>,
    shorteners: string[] = [],
  ): BadWebHostsLookup => {
    const rules = ruleMap(scores);
    return {
      getAll: () => Object.keys(rules),
      getScore: (fqdn) => (fqdn ? (rules[fqdn] ?? 0) : 0),
      looksLikeAnUnknownShortener: (fqdn) => Boolean(fqdn && shorteners.includes(fqdn)),
    };
  };

  const trustedWebHosts = (hosts: string[]): TrustedWebHostsLookup => ({
    getAll: () => hosts,
    isTrusted: (fqdn) => Boolean(fqdn && hosts.includes(fqdn)),
  });

  const scan = (
    raw: string,
    overrides: Partial<ScoringMessage> = {},
    bad: BadWebHostsLookup = badWebHosts({}),
    trusted: TrustedWebHostsLookup = trustedWebHosts([]),
  ): { result: UrlScannerResult; notes: string[] } => {
    const message = messageFor(raw, overrides, { raw });
    const result = { score: 0 } as UrlScannerResult;
    createUrlScanner(bad, trusted).scan(message, result);
    return { result, notes: message.notes };
  };

  it('credits a message with no links', () => {
    const { result, notes } = scan('please send me a quote');

    expect(result.score).toBe(-0.1);
    expect(result.urls).toEqual([]);
    expect(notes).toEqual([]);
  });

  it('charges the flat score for an unknown host', () => {
    const { result, notes } = scan('see https://example.com for details');

    expect(result.score).toBe(1.3);
    expect(result.urls).toEqual([{ url: 'example.com', count: 1, score: 1.3 }]);
    expect(notes).toEqual(['Found one URL (total instances=1)']);
  });

  it('counts repeats of one host once, at multiplied score', () => {
    const { result, notes } = scan('https://example.com and https://example.com/again');

    expect(result.urls).toEqual([{ url: 'example.com', count: 2, score: 2.6 }]);
    expect(result.score).toBe(2.6);
    expect(notes).toEqual(['Found one URL (total instances=2)']);
  });

  it('reports distinct hosts and total instances separately', () => {
    const { notes } = scan('https://a.com https://b.com https://a.com');

    expect(notes).toEqual(['Found 2 URLs (total instances=3)']);
  });

  it('strips a leading www. so the host matches its rule', () => {
    const { result } = scan('www.spam.example for details', {}, badWebHosts({ 'spam.example': 9 }));

    expect(result.urls).toEqual([{ url: 'spam.example', count: 1, score: 9 }]);
  });

  it('finds links in the submitted fields as well as the body', () => {
    const { result } = scan('no links here', { fields: { website: 'HTTPS://Example.COM' } });

    expect(result.urls).toEqual([{ url: 'example.com', count: 1, score: 1.3 }]);
  });

  it("exempts the caller's own hostname", () => {
    const { result } = scan('as seen on https://client.example', {
      licence: { language: 'en', clientHostName: 'client.example' },
    });

    // Falls all the way through to the clean-message credit.
    expect(result.score).toBe(-0.1);
    expect(result.urls).toEqual([]);
  });

  it('ignores a caller hostname with no dot in it', () => {
    // ss2 defaults `clientHostName` to '', and a bare label could never be a
    // real host, so the guard is a dot test rather than a truthiness test.
    const { result } = scan('see https://localhost/x', {
      licence: { language: 'en', clientHostName: 'localhost' },
    });

    expect(result.score).toBe(1.3);
  });

  it('exempts a host on the trusted list', () => {
    const { result } = scan(
      'https://trusted.example and https://other.example',
      {},
      badWebHosts({}),
      trustedWebHosts(['trusted.example']),
    );

    expect(result.urls).toEqual([{ url: 'other.example', count: 1, score: 1.3 }]);
  });

  it('raises an unknown shortener to the shortener score', () => {
    const { result, notes } = scan('https://bit.ly/abc', {}, badWebHosts({}, ['bit.ly']));

    expect(result.score).toBe(2);
    expect(notes).toEqual([
      'Looks like a new URL shortener: bit.ly',
      'Found one URL (total instances=1)',
    ]);
  });

  it('never lowers a known-bad host that also looks like a shortener', () => {
    // ⚠ The shortener score is a floor, not an addition.
    const { result, notes } = scan(
      'https://bad.ly/abc',
      {},
      badWebHosts({ 'bad.ly': 9 }, ['bad.ly']),
    );

    expect(result.score).toBe(9);
    expect(notes).toEqual(['Found one URL (total instances=1)']);
  });

  it('notes a repeated shortener host only once', () => {
    const { notes } = scan('https://bit.ly/a https://bit.ly/b', {}, badWebHosts({}, ['bit.ly']));

    expect(notes.filter((note) => note.startsWith('Looks like'))).toHaveLength(1);
  });

  it('fixes a host score at first sighting, even if a later rule would differ', () => {
    const { result } = scan(
      'https://known.example https://known.example',
      {},
      badWebHosts({ 'known.example': 0.5 }),
    );

    expect(result.urls).toEqual([{ url: 'known.example', count: 2, score: 1 }]);
  });

  it('skips a match the URL parser rejects', () => {
    const { result } = scan('www.');

    expect(result.score).toBe(-0.1);
  });

  it('does not let a prototype-keyed hostname pollute Object.prototype', () => {
    // On a plain `{}`, `https://__proto__` would write `count = NaN` to `Object.prototype`.
    const { result } = scan('https://__proto__ and https://constructor');

    expect(({} as Record<string, unknown>)['count']).toBeUndefined();
    expect((Object as unknown as Record<string, unknown>)['count']).toBeUndefined();

    // ss3 also *scores* both hosts, where ss2 silently dropped them: `for…in`
    // never enumerates an inherited key, so they cost nothing.
    expect(result.urls.map((entry) => entry.url).sort()).toEqual(['__proto__', 'constructor']);
    expect(result.score).toBeCloseTo(2.6, 10);
  });
});

describe('suspicious-email-address-scanner', () => {
  const badWebHosts = (scores: Record<string, number>): BadWebHostsLookup => {
    const rules = ruleMap(scores);
    return {
      getAll: () => Object.keys(rules),
      getScore: (fqdn) => (fqdn ? (rules[fqdn] ?? 0) : 0),
      looksLikeAnUnknownShortener: () => false,
    };
  };

  const scan = (
    fields: Record<string, string>,
    overrides: Partial<ScoringMessage> = {},
    bad: BadWebHostsLookup = badWebHosts({}),
  ): { result: SuspiciousEmailAddressResult; notes: string[] } => {
    const message = messageFor('hello there please read', { fields, ...overrides });
    const result = { score: 0 } as SuspiciousEmailAddressResult;
    createSuspiciousEmailAddressScanner(bad).scan(message, result);
    return { result, notes: message.notes };
  };

  it('ignores a field that is not an email address', () => {
    const { result } = scan({ name: 'Alice Smith', phone: '01234 567890' });

    expect(result.score).toBe(0);
    expect(result.addresses).toEqual([]);
  });

  it('records an ordinary address at zero rather than omitting it', () => {
    const { result } = scan({ email: 'alice@example.com' });

    expect(result.score).toBe(0);
    expect(result.addresses).toEqual([{ address: 'alice@example.com', score: 0, count: 1 }]);
  });

  it('scores the Gmail dot-trick, and harder past the second tier', () => {
    // Three dots to reach the first tier, five for the second.
    const tier1 = scan({ email: 'a.b.c.d@gmail.com' });
    expect(tier1.result.score).toBe(1.5);
    expect(tier1.notes).toEqual(['Found an email address with 3 dots in the prefix']);

    const tier2 = scan({ email: 'a.b.c.d.e.f@gmail.com' });
    expect(tier2.result.score).toBe(5);
    expect(tier2.notes).toEqual(['Found an email address with 5 dots in the prefix (extreme)']);
  });

  it('leaves one or two dots alone', () => {
    expect(scan({ email: 'alice.smith@example.com' }).result.score).toBe(0);
    expect(scan({ email: 'a.b.c@example.com' }).result.score).toBe(0);
  });

  it('does not escalate to the second tier at four dots', () => {
    expect(scan({ email: 'a.b.c.d.e@gmail.com' }).result.score).toBe(1.5);
  });

  it('scores unusual characters in the local part in two tiers', () => {
    expect(scan({ email: 'a%b&c@example.com' }).result.score).toBe(1.5);
    expect(scan({ email: 'a%b&c%d@example.com' }).result.score).toBe(5);
  });

  it('stacks the dot and character signals on one address', () => {
    const { result } = scan({ email: 'a.b.c.d%e&f@example.com' });

    expect(result.score).toBe(3); // 1.5 dots + 1.5 characters
  });

  it('counts only dots in the local part, not the domain', () => {
    expect(scan({ email: 'alice@a.b.c.d.example.com' }).result.score).toBe(0);
  });

  it('scores a tainted sender domain', () => {
    const { result, notes } = scan(
      { email: 'someone@spam.example' },
      {},
      badWebHosts({ 'spam.example': 6 }),
    );

    expect(result.score).toBe(6);
    expect(notes).toEqual(['Sender domain "spam.example" is tainted']);
  });

  it("scores an address whose TLD is on the caller's country block-list", () => {
    const { result, notes } = scan(
      { email: 'someone@example.ru' },
      { countryRestriction: { mode: 'block-list', countryCodes: ['RU', 'CN'] } },
    );

    expect(result.score).toBe(5);
    expect(notes).toEqual(['Sender country for ".ru" email addresses is blocked']);
  });

  it('ignores country codes under allow-list mode', () => {
    // ⚠ Only block-list contributes here; allow-list is the reputation
    // classifier's business, and double-counting it would be a behaviour change.
    const { result } = scan(
      { email: 'someone@example.ru' },
      { countryRestriction: { mode: 'allow-list', countryCodes: ['RU'] } },
    );

    expect(result.score).toBe(0);
  });

  it('matches the block-list against the final label only', () => {
    const { result } = scan(
      { email: 'someone@example.ru.com' },
      { countryRestriction: { mode: 'block-list', countryCodes: ['RU'] } },
    );

    expect(result.score).toBe(0);
  });

  it('scores the same address twice when it arrives in two fields', () => {
    // ⚠ The common "email" plus "confirm email" pair. The recorded `score` is
    // already the sum, and `count` records that it was a duplicate.
    const { result } = scan({ email: 'a.b.c.d@gmail.com', confirm: 'a.b.c.d@gmail.com' });

    expect(result.score).toBe(3);
    expect(result.addresses).toEqual([{ address: 'a.b.c.d@gmail.com', score: 3, count: 2 }]);
  });

  it('takes the domain from the first @, so a second one matches nothing', () => {
    const { result } = scan(
      { email: 'alice@evil.example@spam.example' },
      {},
      badWebHosts({ 'spam.example': 6 }),
    );

    expect(result.score).toBe(0);
  });
});
