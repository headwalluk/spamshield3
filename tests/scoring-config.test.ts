/**
 * Scoring constants. The thresholds are compared with the ones Spam Shield 2 recorded, and reputation
 * bands are checked at their edges.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { getReputation, ipReputation, thresholds } from '../src/scoring/config.js';
import type { Corpus } from '../src/parity/corpus.js';

const here = dirname(fileURLToPath(import.meta.url));
const corpusPath = resolve(here, '..', 'var', 'parity', 'corpus.json');

describe('thresholds vs recorded ss2 output', () => {
  const hasCorpus = existsSync(corpusPath);

  (hasCorpus ? it : it.skip)('match the thresholds ss2 applied on every corpus row', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

    const mismatched = corpus.records.filter(
      (record) =>
        record.expected.result.hamThreshold !== thresholds.ham ||
        record.expected.result.spamThreshold !== thresholds.spam,
    );

    expect(mismatched.map((record) => record.id)).toEqual([]);
    expect(corpus.records.length).toBeGreaterThan(0);
  });

  (hasCorpus ? it : it.skip)('classify every corpus row the way ss2 did', () => {
    // The thresholds are only half the contract; this pins the comparison
    // directions too (>= spam, <= ham), which is what actually produces a verdict.
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

    const wrong = corpus.records.filter((record) => {
      const { score } = record.expected.result;
      const isSpam = score >= thresholds.spam;
      const isHam = score <= thresholds.ham;
      return isSpam !== record.expected.isSpam || isHam !== record.expected.isHam;
    });

    expect(wrong.map((record) => record.id)).toEqual([]);
  });
});

describe('getReputation', () => {
  it.each([
    [0, 'The worst', false],
    [0.09, 'The worst', false],
    // Boundaries are exclusive: a score equal to a threshold falls to the next band.
    [0.1, 'Very poor', false],
    [0.29, 'Very poor', false],
    [0.3, 'Poor', false],
    [0.5, 'Probably poor', false],
    [0.6, 'Suspicious', true],
    [0.7, 'Sub-par', true],
    [0.8, 'Neutral', true],
    [0.98, 'Neutral', true],
  ])('scores %s as "%s"', (score, description, isOk) => {
    expect(getReputation(score)).toEqual({ score, description, isOk });
  });

  it('calls anything at or above the highest threshold Perfect', () => {
    // 0.99 is the top band's threshold, so it is NOT < 0.99 and falls through.
    expect(getReputation(0.99)).toEqual({ score: 0.99, description: 'Perfect', isOk: true });
    expect(getReputation(1)).toEqual({ score: 1, description: 'Perfect', isOk: true });
  });

  it('treats the base score as Neutral', () => {
    // An IP with no recorded events starts at 0.95 — deliberately just short of
    // Perfect, so a clean-but-unknown address is not treated as trusted.
    const reputation = getReputation(ipReputation.baseScore);

    expect(reputation.description).toBe('Neutral');
    expect(reputation.isOk).toBe(true);
  });
});

describe('reputation weights (lifted from ip-address-controller.js)', () => {
  it('keeps the per-event deductions ss2 applied inline', () => {
    expect(ipReputation.weights).toEqual({
      spam: 0.11,
      failedLogin: 0.12,
      networkAbuse: 0.13,
      vulnProbe: 0.14,
      hardBlock: 1.0,
    });
  });

  it('floors an IP on a single hard block', () => {
    // baseScore - hardBlock weight <= 0, which is what makes one hard block
    // decisive regardless of any other history. The calculator clamps it.
    expect(ipReputation.baseScore - ipReputation.weights.hardBlock).toBeLessThanOrEqual(0);
  });

  it('orders the bands so the ladder is evaluated correctly', () => {
    const values = ipReputation.reputationThresholds.map((band) => band.threshold);

    expect(values).toEqual([...values].sort((left, right) => left - right));
  });
});
