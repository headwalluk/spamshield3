/**
 * The scoring pipeline, including what no recorded message contains: null fields, a field named
 * `__proto__`, and a classifier that returns NaN.
 */

import type {
  Classifier,
  ClassifierResult,
  ScoringMessage,
} from '../src/scoring/classifiers/types.js';
import { emptyLookups } from './fixtures/empty-lookups.js';
import {
  aggregate,
  checkMessage,
  coerceFields,
  createClassifierRegistry,
  createUnenrichedSender,
  deriveSlug,
  getClassification,
  isHam,
  isHamOrSpam,
  isSpam,
  sanitiseScore,
  scoreMessage,
} from '../src/scoring/message-checker.js';
import { thresholds } from '../src/scoring/config.js';
import type { TokenisedMessage } from '../src/scoring/tokeniser.js';

/** A classifier that scores a fixed amount, for driving the aggregation. */
function fixedScorer(slug: string, score: number, note?: string): Classifier {
  return {
    slug,
    scan(message: ScoringMessage, result: ClassifierResult): void {
      result.score = score;
      if (note) message.notes.push(note);
    },
  };
}

function registryOf(...classifiers: Classifier[]): {
  registrations: {
    slug: string;
    name: string;
    tier: number;
    isEnabled: boolean;
    canBeBypassed: boolean;
    description: string;
    classifier: Classifier;
  }[];
  pendingClassifiers: string[];
} {
  return {
    registrations: classifiers.map((classifier) => ({
      slug: classifier.slug,
      name: classifier.slug,
      tier: 1,
      isEnabled: true,
      canBeBypassed: true,
      description: '',
      classifier,
    })),
    pendingClassifiers: [],
  };
}

function messageFor(sanitised: string, fields: Record<string, string> = {}): ScoringMessage {
  return {
    source: {
      raw: sanitised,
      rawPadded: ` ${sanitised} `,
      normalised: sanitised,
      stripped: sanitised,
      sanitised,
      sanitisedPadded: ` ${sanitised} `,
      sanitisedWithoutSalutation: sanitised,
      salutation: '',
      allSalutations: [],
      salutationScore: 0,
      words: sanitised.split(' ').filter((word) => word),
      nonSpaceCharacterCount: sanitised.replaceAll(' ', '').length,
      languages: {
        latin: { name: 'Latin', chars: [] },
        cyrillic: { name: 'Cyrillic', chars: [] },
        bengali: { name: 'Bengali', chars: [] },
        nonLatin: { name: 'non-Latin', chars: [] },
      },
    } satisfies TokenisedMessage,
    licence: { language: 'en' },
    fields,
    sender: createUnenrichedSender(undefined),
    notes: [],
  };
}

/** ss2's eleven registrations, in ss2's `init()` order. */
const SS2_REGISTRATION_ORDER = [
  'sanity-checker',
  'hints-processor',
  'phrase-scanner',
  'opening-phrase-scanner',
  'word-scanner',
  'whole-message-checker',
  'url-scanner',
  'sender-ip-reputation',
  'suspicious-email-address-scanner',
  'regex-tester',
  'bad-fields',
];

describe('deriveSlug', () => {
  // ss2 derives each slug from the display name, so these pairs are the contract
  // between the registry and the recorded `classifiers` keys.
  it.each([
    ['Sanity checker', 'sanity-checker'],
    ['Hints processor', 'hints-processor'],
    ['Phrase scanner', 'phrase-scanner'],
    ['Opening phrase scanner', 'opening-phrase-scanner'],
    ['Word scanner', 'word-scanner'],
    ['Whole message checker', 'whole-message-checker'],
    ['URL scanner', 'url-scanner'],
    ['Sender IP reputation', 'sender-ip-reputation'],
    ['Suspicious email address scanner', 'suspicious-email-address-scanner'],
    ['RegEx tester', 'regex-tester'],
    ['Bad Fields', 'bad-fields'],
  ])('derives %s → %s', (name, slug) => {
    expect(deriveSlug(name)).toBe(slug);
  });
});

describe('createClassifierRegistry', () => {
  it('registers all eleven classifiers in ss2 init() order', () => {
    const registry = createClassifierRegistry(emptyLookups());
    expect(registry.registrations.map((entry) => entry.slug)).toEqual(SS2_REGISTRATION_ORDER);
  });

  it('reports sender-ip-reputation as pending when it has not been supplied', () => {
    const registry = createClassifierRegistry(emptyLookups());
    // Non-empty means this registry under-scores and must not serve traffic.
    expect(registry.pendingClassifiers).toEqual(['sender-ip-reputation']);
  });

  it('reports nothing pending once a reputation classifier is supplied', () => {
    const registry = createClassifierRegistry(emptyLookups(), {
      senderIpReputation: fixedScorer('sender-ip-reputation', 0),
    });
    expect(registry.pendingClassifiers).toEqual([]);
  });

  it('rejects a classifier whose slug disagrees with its registered name', () => {
    // A silent mismatch would key the recorded output wrongly, so it must throw.
    expect(() =>
      createClassifierRegistry(emptyLookups(), {
        senderIpReputation: fixedScorer('sender-ip-rep', 0),
      }),
    ).toThrow(/slug mismatch/i);
  });

  it('marks the same classifiers bypassable as ss2 does', () => {
    const registry = createClassifierRegistry(emptyLookups());
    const bypassable = registry.registrations
      .filter((entry) => entry.canBeBypassed)
      .map((entry) => entry.slug);
    expect(bypassable).toEqual([
      'url-scanner',
      'sender-ip-reputation',
      'suspicious-email-address-scanner',
      'regex-tester',
      'bad-fields',
    ]);
  });
});

describe('sanitiseScore', () => {
  it('rounds to three decimal places', () => {
    expect(sanitiseScore(1.23456)).toBe(1.235);
    expect(sanitiseScore(1.23444)).toBe(1.234);
  });

  it('rounds half up toward positive infinity, as Math.round does', () => {
    expect(sanitiseScore(0.0005)).toBe(0.001);
    // ⚠ Not -0.001: Math.round(-0.5) is -0, so negative halves round *up*.
    expect(sanitiseScore(-0.0005)).toBe(-0);
  });

  it('leaves an already-3dp score untouched', () => {
    // Every one of the corpus's 16,071 recorded per-classifier scores is
    // 3dp-stable, which is what lets the sum agree with ss2's recorded total.
    for (const score of [-0.2, -0.1, 0, 1.3, 2.9, 3.2, 5, 20, 100]) {
      expect(sanitiseScore(score)).toBe(score);
    }
  });

  it('absorbs binary floating-point drift in a sum', () => {
    // 0.1 + 0.2 is 0.30000000000000004; the 3dp rounding is what hides that.
    expect(sanitiseScore(0.1 + 0.2)).toBe(0.3);
  });
});

describe('thresholds', () => {
  it('classifies exactly at the spam threshold as Spam', () => {
    // Inclusive: ss2 tests `score >= config.thresholds.spam`.
    expect(getClassification(thresholds.spam)).toBe('Spam');
    expect(isSpam(thresholds.spam)).toBe(true);
  });

  it('classifies exactly at the ham threshold as Ham', () => {
    expect(getClassification(thresholds.ham)).toBe('Ham');
    expect(isHam(thresholds.ham)).toBe(true);
  });

  it('classifies just inside either threshold as Neutral', () => {
    expect(getClassification(2.899)).toBe('Neutral');
    expect(getClassification(-0.199)).toBe('Neutral');
    expect(getClassification(0)).toBe('Neutral');
    expect(isHamOrSpam(0)).toBe(false);
  });

  it('reports Spam and Ham as mutually exclusive across the range', () => {
    for (const score of [-100, -0.2, -0.199, 0, 2.899, 2.9, 100]) {
      expect(isSpam(score) && isHam(score)).toBe(false);
      expect(isHamOrSpam(score)).toBe(isSpam(score) || isHam(score));
    }
  });
});

describe('coerceFields', () => {
  it('passes strings through untouched', () => {
    expect(coerceFields({ name: 'Paul', empty: '' })).toEqual({ name: 'Paul', empty: '' });
  });

  it('turns null and undefined into empty strings', () => {
    // The crash this prevents: ss2's own regex-tester throws on
    // `null.toLowerCase()` for var/raw-messages/spam-25.json.
    expect(coerceFields({ nothing: null, missing: undefined })).toEqual({
      nothing: '',
      missing: '',
    });
  });

  it('JSON-stringifies everything else, as ss2 does', () => {
    expect(coerceFields({ count: 123, flag: true, list: ['a', 'b'], nested: { x: 1 } })).toEqual({
      count: '123',
      flag: 'true',
      list: '["a","b"]',
      nested: '{"x":1}',
    });
  });

  it('preserves a field literally named __proto__', () => {
    // ⚠ Third member of the prototype-key family. A plain `{}` accumulator drops
    // this field entirely: `coerced['__proto__'] = 'x'` hits the inherited setter,
    // which ignores a string, so no own property is ever created. ss2 does not
    // have the problem because it assigns over a key JSON.parse already made own.
    const coerced = coerceFields(JSON.parse('{"__proto__":"payload","name":"Paul"}'));
    expect(Object.keys(coerced)).toEqual(['__proto__', 'name']);
    expect(coerced['__proto__']).toBe('payload');
  });

  it('does not adopt inherited properties', () => {
    // ss2 iterates with `for…in`, which would walk a polluted prototype into the
    // scored field set. `Object.keys` is own-properties only.
    const polluted = Object.create({ inherited: 'leaked' }) as Record<string, unknown>;
    polluted['own'] = 'kept';
    expect(coerceFields(polluted)).toEqual({ own: 'kept' });
  });

  it('returns a new object rather than mutating the request body', () => {
    const original = { count: 123 };
    coerceFields(original);
    expect(original.count).toBe(123);
  });
});

describe('aggregate', () => {
  it('rounds each classifier score to 3dp and writes it back', () => {
    // ss2 stores the rounded score on the classifier's own result, so the
    // recorded per-classifier value is the 3dp one.
    const classifiers = { a: { score: 1.23456 }, b: { score: 0.0004 } };
    aggregate(classifiers);
    expect(classifiers['a'].score).toBe(1.235);
    expect(classifiers['b'].score).toBe(0);
  });

  it('sums the rounded scores and rounds the total again', () => {
    const { classification } = aggregate({
      a: { score: 1.0005 },
      b: { score: 2.0005 },
    });
    // 1.001 + 2.001 = 3.002, not round(1.0005 + 2.0005) = 3.001.
    expect(classification.score).toBe(3.002);
  });

  it('reports the thresholds it compared against', () => {
    const { classification } = aggregate({ a: { score: 0 } });
    expect(classification.hamThreshold).toBe(thresholds.ham);
    expect(classification.spamThreshold).toBe(thresholds.spam);
  });

  it('produces a Spam verdict once the total reaches the threshold', () => {
    const { classification } = aggregate({ a: { score: 2.8 }, b: { score: 0.1 } });
    expect(classification).toMatchObject({
      score: 2.9,
      description: 'Spam',
      isSpam: true,
      isHam: false,
    });
  });

  it('produces a Ham verdict at the ham threshold', () => {
    const { classification } = aggregate({ a: { score: -0.1 }, b: { score: -0.1 } });
    expect(classification).toMatchObject({
      score: -0.2,
      description: 'Ham',
      isSpam: false,
      isHam: true,
    });
  });

  it('records no defects for ordinary scores', () => {
    const { scoringDefects } = aggregate({ a: { score: 1 }, b: { score: -0.1 } });
    expect(scoringDefects).toEqual([]);
  });

  describe('the non-finite guard', () => {
    // ⚠ ss2 has no guard here, and this is the amplifier that turned both
    // prototype-key bugs into scoring bypasses rather than crashes: NaN fails
    // `>= spam` *and* `<= ham`, so a single NaN silently forced Neutral and the
    // message was delivered. ss3 substitutes 0 and records the defect.
    it.each([
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['-Infinity', -Infinity],
    ])('replaces a %s classifier score with 0 and records a defect', (_label, score) => {
      const classifiers = { broken: { score }, spammy: { score: 3.0 } };
      const { classification, scoringDefects } = aggregate(classifiers);

      expect(classifiers['broken'].score).toBe(0);
      expect(scoringDefects).toHaveLength(1);
      expect(scoringDefects[0]).toContain('broken');
      // The surviving classifier still decides the verdict — the whole point.
      expect(classification.score).toBe(3);
      expect(classification.description).toBe('Spam');
    });

    it('does not let one NaN classifier suppress a spam verdict', () => {
      // The regression this exists for. Without the guard the total is NaN and
      // the verdict is Neutral, so a message scoring 100 is delivered.
      const { classification } = aggregate({
        broken: { score: NaN },
        hint: { score: 100 },
      });
      expect(classification.description).toBe('Spam');
      expect(classification.isSpam).toBe(true);
    });
  });
});

describe('scoreMessage', () => {
  it('keys the results in registration order regardless of scan order', async () => {
    const registry = registryOf(
      fixedScorer('first', 0),
      fixedScorer('second', 0),
      fixedScorer('third', 0),
    );
    const { classifiers } = await scoreMessage(registry, messageFor('hello'));
    expect(Object.keys(classifiers)).toEqual(['first', 'second', 'third']);
  });

  it('sums every registered classifier', async () => {
    const registry = registryOf(fixedScorer('a', 1.5), fixedScorer('b', 1.4));
    const { classification } = await scoreMessage(registry, messageFor('hello'));
    expect(classification.score).toBe(2.9);
    expect(classification.description).toBe('Spam');
  });

  it('omits a bypassed classifier entirely rather than scoring it zero', async () => {
    // ss2 never seeds a key for a bypassed classifier, so it is absent from the
    // recorded output rather than present with 0.
    const registry = registryOf(fixedScorer('kept', 1), fixedScorer('skipped', 100));
    const { classifiers, classification } = await scoreMessage(registry, messageFor('hello'), [
      'skipped',
    ]);
    expect(Object.keys(classifiers)).toEqual(['kept']);
    expect(classification.score).toBe(1);
  });

  it('collects notes in registration order', async () => {
    const registry = registryOf(
      fixedScorer('a', 0, 'first note'),
      fixedScorer('b', 0, 'second note'),
    );
    const message = messageFor('hello');
    await scoreMessage(registry, message);
    expect(message.notes).toEqual(['first note', 'second note']);
  });

  it('awaits an asynchronous classifier', async () => {
    // The reputation classifier queries the database. Its notes land after the
    // synchronous classifiers', which is the order the corpus shows.
    const asyncScorer: Classifier = {
      slug: 'async',
      async scan(message, result): Promise<void> {
        await Promise.resolve();
        result.score = 3;
        message.notes.push('async note');
      },
    };
    const registry = registryOf(asyncScorer, fixedScorer('sync', 0, 'sync note'));
    const message = messageFor('hello');
    const { classification } = await scoreMessage(registry, message);
    expect(classification.score).toBe(3);
    expect(message.notes).toEqual(['sync note', 'async note']);
  });
});

describe('checkMessage', () => {
  const licence = { language: 'en', clientHostName: '' };

  /**
   * A body long enough to clear the sanity-checker's short-body branch.
   *
   * ⚠ Anything of three words or fewer scores `messageSanity.shortBodyScore`
   * (2.5), which quietly shifts every total in this block. The first draft of
   * these tests used "Hello" and every expectation was out by exactly 2.5.
   */
  const ORDINARY_MESSAGE = 'Hello, I would like a quote please.';

  it('scores a plain message through the real registry', async () => {
    const lookups = emptyLookups();
    const registry = createClassifierRegistry(lookups, {
      senderIpReputation: fixedScorer('sender-ip-reputation', 0),
    });

    const result = await checkMessage(
      registry,
      lookups,
      { message: ORDINARY_MESSAGE, fields: { email: 'a@example.com' } },
      licence,
    );

    expect(Object.keys(result.classifiers)).toEqual(SS2_REGISTRATION_ORDER);
    // Nothing matches, so only the three unconditional clean scores apply:
    // phrase -0.1, word -0.1, url -0.1.
    expect(result.classification.score).toBe(-0.3);
    expect(result.classification.description).toBe('Ham');
    expect(result.scoringDefects).toEqual([]);
  });

  it('treats an absent message as empty rather than throwing', async () => {
    const lookups = emptyLookups();
    const registry = createClassifierRegistry(lookups, {
      senderIpReputation: fixedScorer('sender-ip-reputation', 0),
    });
    const result = await checkMessage(registry, lookups, {}, licence);
    expect(result.classification.description).toBeDefined();
    expect(result.scoringDefects).toEqual([]);
  });

  it('survives the field shapes that crash ss2', async () => {
    // The shape of var/raw-messages/spam-25.json, which makes ss2's own
    // regex-tester throw on `null.toLowerCase()`.
    const lookups = emptyLookups();
    const registry = createClassifierRegistry(lookups, {
      senderIpReputation: fixedScorer('sender-ip-reputation', 0),
    });

    const result = await checkMessage(
      registry,
      lookups,
      {
        message: ORDINARY_MESSAGE,
        fields: { foo: null, bar: 123, baz: { nested: true } } as unknown as Record<
          string,
          unknown
        >,
      },
      licence,
    );

    expect(result.scoringDefects).toEqual([]);
    expect(result.classification.score).toBe(-0.3);
  });

  it('carries the sender IP through, unenriched, when reputation is stubbed', async () => {
    const lookups = emptyLookups();
    const registry = createClassifierRegistry(lookups, {
      senderIpReputation: fixedScorer('sender-ip-reputation', 0),
    });
    const result = await checkMessage(
      registry,
      lookups,
      { message: ORDINARY_MESSAGE, ip: '203.0.113.7' },
      licence,
    );
    // The full ss2 v2.27.0 sender shape. With the real classifier stubbed out
    // nothing enriches it, so this is the initialiser as the caller would see it
    // for an address the pipeline never looked up.
    expect(result.sender).toEqual({
      ip: '203.0.113.7',
      country: '??',
      countryName: '??',
      continentName: '??',
      isHeavySpammer: false,
      isSpammer: false,
      isDataCenter: false,
      isAlwaysAllowed: false,
      isHardBlocked: false,
      isBadNetwork: false,
      trustedSource: null,
      asn: null,
      asnOrg: null,
      reputation: { value: null, description: null, isOk: null },
    });
    // ⚠ Key order is serialised contract — this object goes out in the
    // `POST /message` response — and `toEqual` above does not check it, so it is
    // pinned separately against ss2 `message-checker.js`'s initialiser.
    expect(Object.keys(result.sender)).toEqual([
      'ip',
      'country',
      'countryName',
      'continentName',
      'isHeavySpammer',
      'isSpammer',
      'isDataCenter',
      'isAlwaysAllowed',
      'isHardBlocked',
      'isBadNetwork',
      'trustedSource',
      'asn',
      'asnOrg',
      'reputation',
    ]);
    // ⚠ ss2 initialises this true and never assigns it again.
    expect(result.isIpLoggingEnabled).toBe(true);
  });

  it('forces spam when the caller sends the force-to-spam hint', async () => {
    // End-to-end through the real registry: the hint adds 100, which clears the
    // 2.9 threshold even against the three clean scores.
    const lookups = emptyLookups();
    const registry = createClassifierRegistry(lookups, {
      senderIpReputation: fixedScorer('sender-ip-reputation', 0),
    });

    const result = await checkMessage(
      registry,
      lookups,
      { message: ORDINARY_MESSAGE, fields: { 'spam-shield-hints': 'force-to-spam' } },
      licence,
    );

    expect(result.classification.score).toBe(99.7);
    expect(result.classification.description).toBe('Spam');
    expect(result.classification.isSpam).toBe(true);
    expect(result.notes).toContain('The caller suggests this message is spam');
  });
});
