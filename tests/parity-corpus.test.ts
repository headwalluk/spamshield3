/**
 * Checks on the parity corpus itself, including that it holds no sender addresses.
 *
 * The file is ignored by git, so these are skipped when it is missing.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { CORPUS_SCHEMA_VERSION, STUBBED_CLASSIFIERS, type Corpus } from '../src/parity/corpus.js';

const here = dirname(fileURLToPath(import.meta.url));
const corpusPath = resolve(here, '..', 'var', 'parity', 'corpus.json');
const hasCorpus = existsSync(corpusPath);

const describeCorpus = hasCorpus ? describe : describe.skip;

describeCorpus('parity corpus fixture', () => {
  let corpus: Corpus;

  beforeAll(() => {
    corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  });

  it('is the schema version this code understands', () => {
    expect(corpus.schemaVersion).toBe(CORPUS_SCHEMA_VERSION);
    expect(corpus.rowCount).toBe(corpus.records.length);
    expect(corpus.rowCount).toBeGreaterThan(0);
  });

  it('carries no sender IP addresses', () => {
    // Belt and braces: the type has no such field, but this asserts against the
    // serialised bytes, which is what actually sits on disk.
    const raw = readFileSync(corpusPath, 'utf8');
    expect(raw).not.toContain('senderIp');
    expect(raw).not.toContain('senderCountry');
  });

  it('has per-classifier scores that sum to the recorded total', () => {
    // ss2 summed the 3dp-sanitised per-classifier scores and re-sanitised to 3dp
    // (message-checker.js). If this ever drifts, the oracle is self-inconsistent.
    const divergent = corpus.records.filter((record) => {
      const sum = Object.values(record.expected.classifiers).reduce(
        (total, classifier) => total + classifier.score,
        0,
      );
      return Math.abs(sum - record.expected.result.score) > 1e-9;
    });

    expect(divergent.map((record) => record.id)).toEqual([]);
  });

  it('agrees with itself on classification', () => {
    for (const record of corpus.records) {
      const { result, isHam, isSpam } = record.expected;
      expect(result.isSpam).toBe(isSpam);
      expect(result.isHam).toBe(isHam);
      expect(isHam && isSpam).toBe(false);
      expect(result.description).toBe(isSpam ? 'Spam' : isHam ? 'Ham' : 'Neutral');
    }
  });

  it('recovered allSalutations consistently with the salutation column', () => {
    // allSalutations is not a stored column — it is read back out of the recorded
    // sanity-checker result. If the two ever disagree, that recovery is unsound.
    for (const record of corpus.records) {
      const { salutation, allSalutations } = record.input;
      expect(salutation.length > 0).toBe(allSalutations.length > 0);
    }
  });

  it('holds bodies already tokenised — trimmed and space-collapsed', () => {
    // The harness reconstructs `sanitised` as `(salutation + ' ' + body).trim()`
    // and derives `words` by splitting it. Both rely on this.
    for (const record of corpus.records) {
      const body = record.input.sanitisedWithoutSalutation;
      expect(body).toBe(body.trim());
      expect(body).not.toContain('  ');
    }
  });

  it('marks every stubbed classifier it actually recorded', () => {
    for (const record of corpus.records) {
      for (const slug of STUBBED_CLASSIFIERS) {
        if (slug in record.expected.classifiers) {
          expect(record.replay.stubbedClassifiers).toContain(slug);
        }
      }
    }
  });
});

describe('parity corpus module', () => {
  it('stubs reputation and both raw-body-dependent classifiers', () => {
    // url-scanner and regex-tester read the raw body, which ss2 never logged.
    expect([...STUBBED_CLASSIFIERS].sort()).toEqual([
      'regex-tester',
      'sender-ip-reputation',
      'url-scanner',
    ]);
  });
});
