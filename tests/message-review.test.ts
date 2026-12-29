/**
 * Message review tests — the pure half of `ss3 messages` and the rule commands.
 *
 * The fixtures are invented: a spam message with an email-domain hit, and a ham one.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractCandidateHosts,
  parseRecentMessage,
  selectForReview,
  type RecentMessageRow,
  type ReviewMessage,
} from '../src/admin/recent-messages.js';
import { loadReviewState, saveReviewState } from '../src/admin/review-state.js';
import {
  bodyContainsPhrase,
  canonicalPhrase,
  explainWebHost,
  normaliseFqdn,
  parseScore,
} from '../src/admin/rules.js';
import { buildBadWebHosts } from '../src/lookups/bad-web-hosts.js';

const SPAM_ROW: RecentMessageRow = {
  id: 1002,
  sender_ip: '192.0.2.44',
  caller_host_name: 'studio.example',
  event_time: new Date('2026-10-26T10:08:19Z'),
  message_body: 'we build websites for your clients are you free for a quick call this week',
  is_ham: 0,
  is_spam: 1,
  message_fields: JSON.stringify({
    'your-name': 'Sam Seller',
    'your-email': 'Sam@Seller.Example',
    website: 'https://www.seller.example/partners?ref=1',
  }),
  sender_country: 'GB',
  classifiers: JSON.stringify({
    'phrase-scanner': {
      score: 2.1,
      phrases: [
        { phrase: 'your clients', score: 0.6, count: 1 },
        { phrase: 'we build', score: 0.7, count: 1 },
        { phrase: 'quick call', score: 0.8, count: 1 },
      ],
      accumulator: 0.6,
    },
    'word-scanner': { score: -0.1, words: [] },
    'url-scanner': { score: -0.1, urls: [] },
    'suspicious-email-address-scanner': {
      score: 1,
      addresses: [{ address: 'sam@seller.example', score: 1, count: 1 }],
    },
  }),
  result: JSON.stringify({
    score: 2.9,
    description: 'Spam',
    isSpam: true,
    isHam: false,
    hamThreshold: 0,
    spamThreshold: 0.5,
  }),
  notes: JSON.stringify([
    'Found 3 bad phrases (total instances=3)',
    'Sender domain "seller.example" is tainted',
  ]),
  salutation: 'hi',
  time_to_result: 6,
};

const HAM_ROW: RecentMessageRow = {
  ...SPAM_ROW,
  id: 1001,
  sender_ip: '2001:db8:a6cb:2800:4cc0:8724:1ee2:abff',
  caller_host_name: 'gardener.example',
  message_body: 'please could you quote for trimming two apple trees in the spring',
  is_ham: 1,
  is_spam: 0,
  message_fields: JSON.stringify({ name: 'A Customer' }),
  classifiers: JSON.stringify({
    'phrase-scanner': { score: -0.1, phrases: [] },
    'url-scanner': { score: -0.1, urls: [{ url: 'casino.example', count: 1, score: 1.3 }] },
  }),
  result: JSON.stringify({ score: -0.3, description: 'Ham', isSpam: false, isHam: true }),
  notes: '[]',
  salutation: null,
};

describe('parseRecentMessage', () => {
  it('decodes the score, classifiers, matched rules and notes', () => {
    const message = parseRecentMessage(SPAM_ROW);

    expect(message.id).toBe(1002);
    expect(message.score).toBe(2.9);
    expect(message.description).toBe('Spam');
    expect(message.isSpam).toBe(true);
    expect(message.classifierScores.map((entry) => entry.slug)).toEqual([
      'phrase-scanner',
      'word-scanner',
      'url-scanner',
      'suspicious-email-address-scanner',
    ]);
    expect(message.matchedObjects).toEqual([
      { label: 'your clients', score: 0.6 },
      { label: 'we build', score: 0.7 },
      { label: 'quick call', score: 0.8 },
      { label: 'sam@seller.example', score: 1 },
    ]);
    expect(message.notes).toHaveLength(2);
    expect(message.problems).toEqual([]);
  });

  it('reports a truncated result column instead of throwing', () => {
    const message = parseRecentMessage({ ...SPAM_ROW, result: '{"score":2.9,"descri' });

    expect(message.score).toBeNull();
    expect(message.problems).toHaveLength(1);
    expect(message.problems[0]).toMatch(/^result is not valid JSON/);
  });

  it('picks up the opening-phrase scanner’s single phrase', () => {
    const message = parseRecentMessage({
      ...HAM_ROW,
      classifiers: JSON.stringify({ 'opening-phrase-scanner': { score: 4, phrase: 'dear sir' } }),
    });

    expect(message.matchedObjects).toEqual([{ label: 'dear sir', score: 4 }]);
  });
});

describe('extractCandidateHosts', () => {
  it('takes email domains and URL hosts from the fields, lower-cased and de-duplicated', () => {
    expect(extractCandidateHosts(parseRecentMessage(SPAM_ROW))).toEqual([
      'seller.example',
      'www.seller.example',
    ]);
  });

  it('takes hosts from the url-scanner output', () => {
    expect(extractCandidateHosts(parseRecentMessage(HAM_ROW))).toEqual(['casino.example']);
  });

  it('ignores field values that are not hosts', () => {
    const message = parseRecentMessage({
      ...HAM_ROW,
      classifiers: '{}',
      message_fields: JSON.stringify({ phone: '01234 567890', note: 'call me after 5.30' }),
    });

    expect(extractCandidateHosts(message)).toEqual([]);
  });
});

describe('selectForReview', () => {
  const messages: ReviewMessage[] = [
    parseRecentMessage(SPAM_ROW),
    parseRecentMessage(HAM_ROW),
    parseRecentMessage({ ...SPAM_ROW, id: 3, result: JSON.stringify({ score: 25 }) }),
    parseRecentMessage({ ...SPAM_ROW, id: 4, result: '{"score":' }),
  ];
  const ids = (selected: ReviewMessage[]): number[] => selected.map((message) => message.id);
  const base = {
    scoreCeiling: 20,
    dismissed: new Set<number>(),
    includeDismissed: false,
    limit: 50,
  };

  it('hides scores at or above the ceiling but keeps unreadable ones', () => {
    expect(ids(selectForReview(messages, base))).toEqual([1002, 1001, 4]);
  });

  it('treats a ceiling of 0 as no ceiling', () => {
    expect(ids(selectForReview(messages, { ...base, scoreCeiling: 0 }))).toEqual([
      1002, 1001, 3, 4,
    ]);
  });

  it('hides dismissed messages unless asked', () => {
    const dismissed = new Set([1002]);
    expect(ids(selectForReview(messages, { ...base, dismissed }))).toEqual([1001, 4]);
    expect(ids(selectForReview(messages, { ...base, dismissed, includeDismissed: true }))).toEqual([
      1002, 1001, 4,
    ]);
  });

  it('filters by floor, caller and limit', () => {
    expect(ids(selectForReview(messages, { ...base, scoreFloor: 0 }))).toEqual([1002, 4]);
    expect(ids(selectForReview(messages, { ...base, callerHost: 'Gardener.Example' }))).toEqual([
      1001,
    ]);
    expect(ids(selectForReview(messages, { ...base, limit: 1 }))).toEqual([1002]);
  });
});

describe('review state file', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ss3-review-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('starts empty when the file does not exist', () => {
    expect(loadReviewState(join(directory, 'missing.json')).dismissed.size).toBe(0);
  });

  it('round-trips, pruning ids below the oldest live row', () => {
    const path = join(directory, 'state.json');
    const state = loadReviewState(path);
    for (const messageId of [5, 100, 101]) {
      state.dismissed.add(messageId);
    }

    saveReviewState(state, 100);

    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ dismissed: [100, 101] });
    expect([...loadReviewState(path).dismissed]).toEqual([100, 101]);
  });

  it('refuses a malformed file rather than starting over', () => {
    const path = join(directory, 'state.json');
    writeFileSync(path, '{"something":"else"}');

    expect(() => loadReviewState(path)).toThrow(/no "dismissed" array/);
  });
});

describe('normaliseFqdn', () => {
  it.each([
    ['seller.example', 'seller.example'],
    ['  SELLER.EXAMPLE. ', 'seller.example'],
    ['sam@seller.example', 'seller.example'],
    ['https://www.seller.example:8443/partners?ref=1', 'www.seller.example'],
    ['xn--bcher-kva.example', 'xn--bcher-kva.example'],
  ])('%s → %s', (input, expected) => {
    expect(normaliseFqdn(input)).toBe(expected);
  });

  it('rejects a leading dot, which the partial-match quirk would make dead', () => {
    expect(() => normaliseFqdn('.vercel.app')).toThrow(/partial-match option/);
    expect(() => normaliseFqdn('*.vercel.app')).toThrow(/partial-match option/);
  });

  it.each(['localhost', 'not a host', '', 'under_score.com'])('rejects %j', (input) => {
    expect(() => normaliseFqdn(input)).toThrow(/is not a hostname/);
  });
});

describe('explainWebHost', () => {
  const { store } = buildBadWebHosts([
    { fqdn: 'seller.example', score: 4, canBePartial: 0 },
    { fqdn: 'vercel.app', score: 4, canBePartial: 1 },
    { fqdn: 'zero.example', score: 0, canBePartial: 1 },
  ]);

  it('reports an exact rule', () => {
    expect(explainWebHost(store, 'seller.example')).toEqual({
      rule: 'seller.example',
      score: 4,
      isPartial: false,
    });
  });

  it('reports the partial rule covering a subdomain, but not the bare domain', () => {
    expect(explainWebHost(store, 'spam.vercel.app')).toEqual({
      rule: 'vercel.app',
      score: 4,
      isPartial: true,
    });
    expect(explainWebHost(store, 'www.seller.example')).toBeNull();
  });

  it('skips a zero-scored partial, as the lookup does', () => {
    expect(explainWebHost(store, 'a.zero.example')).toBeNull();
  });
});

describe('phrase helpers', () => {
  it('canonicalises the way the lookup does', () => {
    expect(canonicalPhrase('Quick-Call!')).toBe('quick call');
    expect(canonicalPhrase('!!!')).toBe('');
  });

  it('matches whole words in a stored body only', () => {
    expect(bodyContainsPhrase('up for a quick call to see', 'quick call')).toBe(true);
    expect(bodyContainsPhrase('up for a quick caller', 'quick call')).toBe(false);
    expect(bodyContainsPhrase('anything', '')).toBe(false);
  });

  it('parses scores strictly', () => {
    expect(parseScore(' -0.25 ')).toBe(-0.25);
    expect(() => parseScore('')).toThrow();
    expect(() => parseScore('4x')).toThrow();
  });
});
