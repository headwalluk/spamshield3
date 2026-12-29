/**
 * Lookup tests, mostly of ss2 behaviour that looks wrong but affects scores: `docs/rule-lookups.md` §9.
 *
 * A fake knex returns the rows, so no database is needed.
 */

import type { Knex } from 'knex';
import { validate as validateCron } from 'node-cron';
import {
  createLookupRegistry,
  LookupLoadError,
  reloadSchedule,
  RELOAD_MINUTES,
  WORKER_OFFSET_SECONDS,
} from '../src/lookups/index.js';
import { parseWorkerIndex } from '../src/config.js';
import { createBadFieldsLookup } from '../src/lookups/bad-fields.js';
import { createBadNetworksLookup } from '../src/lookups/bad-networks.js';
import { createBadOpeningPhrasesLookup } from '../src/lookups/bad-opening-phrases.js';
import { createBadPhrasesLookup } from '../src/lookups/bad-phrases.js';
import { createBadWebHostsLookup } from '../src/lookups/bad-web-hosts.js';
import { createBadWholeMessagesLookup } from '../src/lookups/bad-whole-messages.js';
import { createBadWordsLookup } from '../src/lookups/bad-words.js';
import { createCountriesLookup } from '../src/lookups/countries.js';
import { createDatacenterAsnsLookup } from '../src/lookups/datacenter-asns.js';
import {
  CORE_DATACENTER_ASNS,
  mergeAsnEntries,
  parseAsnCsv,
  parseAsnList,
} from '../src/lookups/datacenter-asns-sources.js';
import { createRegexTestsLookup } from '../src/lookups/regex-tests.js';
import { createSalutationsLookup } from '../src/lookups/salutations.js';
import { createTrustedWebHostsLookup } from '../src/lookups/trusted-web-hosts.js';
import { tokenise } from '../src/scoring/tokeniser.js';

type Rows = Record<string, unknown[]>;

/**
 * A knex stand-in: `db('table').select(…).orderByRaw(…)` resolves to whatever
 * rows the test supplied for that table. Ordering is the test's job — the real
 * ORDER BY happens in MariaDB, so rows are supplied in the order the query
 * would have returned them.
 */
function fakeDb(rows: Rows, failOn?: string): Knex {
  const builder = (table: string): unknown => {
    const chain = {
      select: () => chain,
      orderByRaw: () => chain,
      join: () => chain,
      where: () => chain,
      orderBy: () => chain,
      then: (
        onFulfilled: (value: unknown[]) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) =>
        (table === failOn
          ? Promise.reject(new Error(`ECONNREFUSED reading ${table}`))
          : Promise.resolve(rows[table] ?? [])
        ).then(onFulfilled, onRejected),
    };
    return chain;
  };

  return Object.assign(builder, { raw: (sql: string) => sql }) as unknown as Knex;
}

describe('bad-fields', () => {
  it('holds rules as rows and indexed by value', async () => {
    const lookup = createBadFieldsLookup(
      fakeDb({
        bad_fields: [
          { field_type: 'email-address', field_value: 'spam@example.com', score: 20 },
          { field_type: 'name', field_value: 'Xrumer', score: 5 },
        ],
      }),
    );

    await expect(lookup.reload()).resolves.toBe(2);
    expect(lookup.getValues()).toHaveLength(2);
    expect(lookup.getAll()['spam@example.com']).toEqual({ score: 20 });
    expect(lookup.getAll()['Xrumer']).toEqual({ score: 5 });
  });

  it('collapses the same value under two field types, last row winning', async () => {
    const lookup = createBadFieldsLookup(
      fakeDb({
        bad_fields: [
          { field_type: 'email-address', field_value: 'shared', score: 1 },
          { field_type: 'name', field_value: 'shared', score: 9 },
        ],
      }),
    );

    await lookup.reload();

    // Both rows survive in getValues(); only one survives the index.
    expect(lookup.getValues()).toHaveLength(2);
    expect(lookup.getAll()['shared']).toEqual({ score: 9 });
  });

  it('indexes a NULL value under the literal key "null"', async () => {
    const lookup = createBadFieldsLookup(
      fakeDb({ bad_fields: [{ field_type: 'name', field_value: null, score: 3 }] }),
    );

    await lookup.reload();
    expect(lookup.getAll()['null']).toEqual({ score: 3 });
  });
});

describe('bad-networks', () => {
  it('returns CIDR strings as stored', async () => {
    const lookup = createBadNetworksLookup(
      fakeDb({ bad_networks: [{ network: '192.0.2.0/24' }, { network: '2001:db8::/32' }] }),
    );

    await expect(lookup.reload()).resolves.toBe(2);
    expect(lookup.getAll()).toEqual(['192.0.2.0/24', '2001:db8::/32']);
    expect(lookup.getSources()).toEqual([]);
  });

  const sourceRow = {
    slug: 'spamhaus-drop',
    credit: 'The Spamhaus Project',
    copyright: '(c) 2026',
    terms_url: 'https://example.invalid/terms',
    published_at: new Date('2026-12-15T20:26:44Z'),
    fetched_at: new Date('2026-12-16T05:17:00Z'),
    network_count: 2,
    is_expired: 0,
  };

  it('appends the imported ranges without repeating a hand-entered one', async () => {
    const lookup = createBadNetworksLookup(
      fakeDb({
        bad_networks: [{ network: '5.5.0.0/16' }, { network: '6.6.6.0/24' }],
        network_sources: [sourceRow],
        imported_networks: [{ network: '6.6.6.0/24' }, { network: '7.7.7.0/24' }],
      }),
    );

    await expect(lookup.reload()).resolves.toBe(3);
    expect(lookup.getAll()).toEqual(['5.5.0.0/16', '6.6.6.0/24', '7.7.7.0/24']);
    expect(lookup.getSources()).toEqual([
      {
        source: 'spamhaus-drop',
        credit: 'The Spamhaus Project',
        copyright: '(c) 2026',
        termsUrl: 'https://example.invalid/terms',
        publishedAt: '2026-12-15T20:26:44.000Z',
      },
    ]);
  });

  it('drops an expired source, and logs it once', async () => {
    const errors: string[] = [];
    const lookup = createBadNetworksLookup(
      fakeDb({
        bad_networks: [{ network: '5.5.0.0/16' }],
        network_sources: [{ ...sourceRow, is_expired: 1 }],
        imported_networks: [{ network: '7.7.7.0/24' }],
      }),
      { info: () => {}, warn: () => {}, error: (message) => errors.push(message) },
    );

    await lookup.reload();
    await lookup.reload();
    expect(lookup.getAll()).toEqual(['5.5.0.0/16']);
    expect(lookup.getSources()).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('no longer used');
  });
});

describe('bad-phrases', () => {
  it('canonicalises phrases through the tokeniser and pads them', async () => {
    const lookup = createBadPhrasesLookup(
      fakeDb({ bad_phrases: [{ language: 'en', phrase: 'Cheap-Viagra!', score: 2.5 }] }),
    );

    await lookup.reload();
    expect(lookup.getAll()).toEqual([
      { phrase: 'cheap viagra', paddedPhrase: ' cheap viagra ', score: 2.5 },
    ]);
  });

  it('de-duplicates on the canonicalised phrase, keeping the first row', async () => {
    const lookup = createBadPhrasesLookup(
      fakeDb({
        bad_phrases: [
          { language: 'en', phrase: 'Viagra!', score: 1 },
          { language: 'en', phrase: 'viagra', score: 99 },
        ],
      }),
    );

    await expect(lookup.reload()).resolves.toBe(1);
    expect(lookup.getAll()[0]?.score).toBe(1);
  });

  it('keeps the same phrase under two languages as two scoring rules', async () => {
    const lookup = createBadPhrasesLookup(
      fakeDb({
        bad_phrases: [
          { language: 'en', phrase: 'gratis', score: 1 },
          { language: 'de', phrase: 'gratis', score: 2 },
        ],
      }),
    );

    await expect(lookup.reload()).resolves.toBe(2);
  });

  it('drops rows that canonicalise to nothing', async () => {
    const lookup = createBadPhrasesLookup(
      fakeDb({ bad_phrases: [{ language: 'en', phrase: '!!! ???', score: 5 }] }),
    );

    await expect(lookup.reload()).resolves.toBe(0);
    expect(lookup.getAll()).toEqual([]);
  });
});

describe('bad-opening-phrases', () => {
  it('preserves query order, which is what makes the longest opening win', async () => {
    const lookup = createBadOpeningPhrasesLookup(
      fakeDb({
        bad_opening_phrases: [
          { language: 'en', phrase: 'hello dear friend', score: 3, ignore_salutation: 1 },
          { language: 'en', phrase: 'hello', score: 1, ignore_salutation: 0 },
        ],
      }),
    );

    await lookup.reload();
    expect(lookup.getAll().map((phrase) => phrase.phrase)).toEqual(['hello dear friend', 'hello']);
  });

  it('reads ignore_salutation as a boolean', async () => {
    const lookup = createBadOpeningPhrasesLookup(
      fakeDb({
        bad_opening_phrases: [
          { language: 'en', phrase: 'aaa', score: 1, ignore_salutation: 1 },
          { language: 'en', phrase: 'bbb', score: 1, ignore_salutation: 0 },
        ],
      }),
    );

    await lookup.reload();
    expect(lookup.getAll().map((phrase) => phrase.ignoreSalutation)).toEqual([true, false]);
  });
});

describe('bad-whole-messages', () => {
  it('keeps every row, including duplicates and empties', async () => {
    const lookup = createBadWholeMessagesLookup(
      fakeDb({
        bad_whole_messages: [
          { message: 'Buy now!', score: 10 },
          { message: 'buy now', score: 20 },
          { message: '???', score: 30 },
        ],
      }),
    );

    await expect(lookup.reload()).resolves.toBe(3);
    expect(lookup.getAll()).toEqual([
      { sanitised: 'buy now', score: 10 },
      { sanitised: 'buy now', score: 20 },
      { sanitised: '', score: 30 },
    ]);
  });
});

describe('bad-words', () => {
  const rows = {
    bad_words: [
      { language: 'en', word: 'viagra', score: 2 },
      { language: 'de', word: 'kostenlos', score: 1.5 },
    ],
  };

  it('canonicalises words and drops ones that reduce to nothing', async () => {
    const lookup = createBadWordsLookup(
      fakeDb({
        bad_words: [
          { language: 'en', word: 'Via-gra', score: 2 },
          { language: 'en', word: '!!!', score: 9 },
        ],
      }),
    );

    await expect(lookup.reload()).resolves.toBe(1);
    // 'Via-gra' canonicalises to two words; the store is keyed on the whole
    // canonicalised string, so that is what the scanner has to match.
    expect(lookup.getScore('en', 'via gra')).toBe(2);
  });

  it('keeps the LAST duplicate, unlike the phrase tables which keep the first', async () => {
    const lookup = createBadWordsLookup(
      fakeDb({
        bad_words: [
          { language: 'en', word: 'Viagra', score: 1 },
          { language: 'en', word: 'viagra', score: 99 },
        ],
      }),
    );

    await lookup.reload();
    expect(lookup.getScore('en', 'viagra')).toBe(99);
  });

  it('ignores the language argument and searches every language', async () => {
    const lookup = createBadWordsLookup(fakeDb(rows));
    await lookup.reload();

    // A German word scores even when asked for in English, and vice versa.
    expect(lookup.getScore('en', 'kostenlos')).toBe(1.5);
    expect(lookup.getScore('de', 'viagra')).toBe(2);
    expect(lookup.getScore(null, 'viagra')).toBe(2);
  });

  it('does not stop on a zero or negative score, so a later language can override', async () => {
    const lookup = createBadWordsLookup(
      fakeDb({
        bad_words: [
          { language: 'en', word: 'free', score: 0 },
          { language: 'de', word: 'free', score: 4 },
        ],
      }),
    );

    await lookup.reload();
    expect(lookup.getScore('en', 'free')).toBe(4);
  });

  it('returns 0 for an unknown or empty word', async () => {
    const lookup = createBadWordsLookup(fakeDb(rows));
    await lookup.reload();

    expect(lookup.getScore('en', 'harmless')).toBe(0);
    expect(lookup.getScore('en', '')).toBe(0);
    expect(lookup.getScore('en', null)).toBe(0);
  });
});

describe('bad-web-hosts', () => {
  const lookupFor = (rows: unknown[]) => createBadWebHostsLookup(fakeDb({ bad_web_hosts: rows }));

  it('scores an exact match', async () => {
    const lookup = lookupFor([{ fqdn: 'bad.example', score: 4, canBePartial: 0 }]);
    await lookup.reload();

    expect(lookup.getScore('bad.example')).toBe(4);
    expect(lookup.getScore('other.example')).toBe(0);
  });

  it('matches a partial rule as a domain suffix, but not the bare domain itself', async () => {
    const lookup = lookupFor([{ fqdn: 'bad.example', score: 4, canBePartial: 1 }]);
    await lookup.reload();

    expect(lookup.getScore('www.bad.example')).toBe(4);
    // Exact match still wins for the bare domain — same score, different path.
    expect(lookup.getScore('bad.example')).toBe(4);
    // A suffix that is not on a label boundary must not match.
    expect(lookup.getScore('notbad.example')).toBe(0);
  });

  it('never matches a partial rule stored with a leading dot (the substr(0) quirk)', async () => {
    // ss2 prepends a dot unconditionally, so this rule becomes '..example' —
    // which nothing can end with. Pinned because it is a live constraint on the
    // rule data, not a theoretical one.
    const lookup = lookupFor([{ fqdn: '.bad.example', score: 4, canBePartial: 1 }]);
    await lookup.reload();

    expect(lookup.getScore('www.bad.example')).toBe(0);
  });

  it('returns 0 rather than throwing on a null fqdn', async () => {
    const lookup = lookupFor([{ fqdn: 'bad.example', score: 4, canBePartial: 1 }]);
    await lookup.reload();

    expect(lookup.getScore(null)).toBe(0);
    expect(lookup.getScore('')).toBe(0);
  });

  it('lists only the exact hosts', async () => {
    const lookup = lookupFor([
      { fqdn: 'a.example', score: 1, canBePartial: 0 },
      { fqdn: 'b.example', score: 2, canBePartial: 1 },
    ]);
    await lookup.reload();

    expect(lookup.getAll()).toEqual(['a.example', 'b.example']);
  });

  describe('looksLikeAnUnknownShortener', () => {
    it('flags a short unknown host with few labels', async () => {
      const lookup = lookupFor([]);
      await lookup.reload();

      expect(lookup.looksLikeAnUnknownShortener('bit.ly')).toBe(true);
      expect(lookup.looksLikeAnUnknownShortener('t.co')).toBe(true);
    });

    it('does not flag a known host, a long label, or too many labels', async () => {
      const lookup = lookupFor([{ fqdn: 'bit.ly', score: 4, canBePartial: 0 }]);
      await lookup.reload();

      expect(lookup.looksLikeAnUnknownShortener('bit.ly')).toBe(false);
      expect(lookup.looksLikeAnUnknownShortener('example.com')).toBe(false);
      expect(lookup.looksLikeAnUnknownShortener('a.b.c.d')).toBe(false);
      expect(lookup.looksLikeAnUnknownShortener('localhost')).toBe(false);
      expect(lookup.looksLikeAnUnknownShortener(null)).toBe(false);
    });
  });
});

describe('countries', () => {
  const build = () =>
    createCountriesLookup(
      fakeDb({
        countries: [
          { countryCode2: 'GB', countryCode3: 'GBR', countryName: 'United Kingdom', score: 0 },
          { countryCode2: 'RU', countryCode3: 'RUS', countryName: 'Russia', score: 3 },
        ],
      }),
    );

  it('resolves a known country', async () => {
    const lookup = build();
    await expect(lookup.reload()).resolves.toBe(2);

    expect(lookup.getCountry('GB')).toEqual({
      countryCode2: 'GB',
      countryCode3: 'GBR',
      name: 'United Kingdom',
      score: 0,
    });
  });

  it('falls back to the XX placeholder rather than null', async () => {
    const lookup = build();
    await lookup.reload();

    expect(lookup.getCountry('ZZ').countryCode2).toBe('XX');
    expect(lookup.getCountry(null).score).toBe(0);
    expect(lookup.getName('ZZ')).toBe('No country');
    expect(lookup.isValid('ZZ')).toBe(false);
    expect(lookup.isValid('GB')).toBe(true);
  });

  it('treats any positive score as tainted', async () => {
    const lookup = build();
    await lookup.reload();

    expect(lookup.isTainted('RU')).toBe(true);
    expect(lookup.isTainted('GB')).toBe(false);
    expect(lookup.isTainted('ZZ')).toBe(false);
  });

  it('drops a country that has been deleted from the table (ss2 kept it forever)', async () => {
    const lookup = build();
    await lookup.reload();
    expect(lookup.isValid('RU')).toBe(true);

    const shrunk = createCountriesLookup(
      fakeDb({
        countries: [
          { countryCode2: 'GB', countryCode3: 'GBR', countryName: 'United Kingdom', score: 0 },
        ],
      }),
    );
    await shrunk.reload();
    expect(shrunk.isValid('RU')).toBe(false);
  });
});

describe('trusted-web-hosts', () => {
  it('returns hostnames, not array indices', async () => {
    const lookup = createTrustedWebHostsLookup(
      fakeDb({ trusted_web_hosts: [{ fqdn: 'youtube.com' }, { fqdn: 'linkedin.com' }] }),
    );

    await expect(lookup.reload()).resolves.toBe(2);
    // ss2 returned ['0', '1'] here — Object.keys() on an array.
    expect(lookup.getAll()).toEqual(['youtube.com', 'linkedin.com']);
    expect(lookup.isTrusted('youtube.com')).toBe(true);
    expect(lookup.isTrusted('evil.example')).toBe(false);
    expect(lookup.isTrusted(null)).toBe(false);
  });
});

describe('salutations', () => {
  const build = () =>
    createSalutationsLookup(
      fakeDb({
        // As MariaDB would return them: LENGTH(phrase) DESC.
        salutations: [
          { language: 'en', phrase: 'Dear Sir', score: 0.5 },
          { language: 'en', phrase: 'dear', score: 0.2 },
          { language: 'en', phrase: 'hi', score: 0 },
        ],
      }),
    );

  it('lower-cases and trims, but does NOT tokenise', async () => {
    const lookup = build();
    await lookup.reload();

    expect(lookup.getSalutations()).toEqual(['dear sir', 'dear', 'hi']);
  });

  it('preserves longest-first order, which is what makes peeling longest-match-wins', async () => {
    const lookup = build();
    await lookup.reload();

    const { salutation, sanitisedWithoutSalutation } = tokenise('Dear Sir, buy now', {
      salutations: lookup,
    });

    expect(salutation).toBe('dear sir');
    expect(sanitisedWithoutSalutation).toBe('buy now');
  });

  it('de-duplicates a phrase shared by two languages, keeping the first score', async () => {
    const lookup = createSalutationsLookup(
      fakeDb({
        salutations: [
          { language: 'en', phrase: 'hallo', score: 1 },
          { language: 'de', phrase: 'Hallo', score: 9 },
        ],
      }),
    );

    // ss2 counts every row it reads, including the duplicate it discards.
    await expect(lookup.reload()).resolves.toBe(2);
    expect(lookup.getSalutations()).toEqual(['hallo']);
    expect(lookup.getScore('hallo')).toBe(1);
  });

  it('scores an unknown phrase as 0', async () => {
    const lookup = build();
    await lookup.reload();

    expect(lookup.getScore('good morning')).toBe(0);
  });
});

describe('regex-tests', () => {
  it('compiles patterns with the g flag and maps the scan flags', async () => {
    const lookup = createRegexTestsLookup(
      fakeDb({
        regex_tests: [
          {
            name: 'cyrillic',
            regex: '[\\u0400-\\u04FF]',
            score: 2,
            requiredMatchCount: 3,
            scan_fields: 1,
            scan_message: 1,
            scan_message_raw: 0,
          },
        ],
      }),
    );

    await expect(lookup.reload()).resolves.toBe(1);

    const test = lookup.getTests()['cyrillic'];
    expect(test).toMatchObject({
      rawExpression: '[\\u0400-\\u04FF]',
      score: 2,
      requiredMatchCount: 3,
      scanFields: true,
      scanMessageSanitised: true,
      scanMessageRaw: false,
    });
    expect(test?.regex.flags).toBe('g');
    // The g flag is what makes the match *count* available, which is what
    // requiredMatchCount is compared against.
    expect('привет'.match(test!.regex)).toHaveLength(6);
  });

  it('skips an invalid pattern instead of abandoning the whole reload', async () => {
    const errors: string[] = [];
    const lookup = createRegexTestsLookup(
      fakeDb({
        regex_tests: [
          {
            name: 'broken',
            regex: '([unclosed',
            score: 1,
            requiredMatchCount: 1,
            scan_fields: 0,
            scan_message: 1,
            scan_message_raw: 0,
          },
          {
            name: 'fine',
            regex: 'spam',
            score: 1,
            requiredMatchCount: 1,
            scan_fields: 0,
            scan_message: 1,
            scan_message_raw: 0,
          },
        ],
      }),
      { info: () => {}, warn: () => {}, error: (message) => errors.push(message) },
    );

    await expect(lookup.reload()).resolves.toBe(1);
    expect(lookup.getTests()['fine']).toBeDefined();
    expect(lookup.getTests()['broken']).toBeUndefined();
    expect(errors[0]).toContain('broken');
  });
});

describe('datacenter-asns', () => {
  it('loads the shipped file at construction, before any reload', () => {
    const lookup = createDatacenterAsnsLookup(fakeDb({}));

    // Populated immediately — it is the one lookup ss2 also had at boot.
    expect(lookup.size()).toBeGreaterThan(0);
    expect(lookup.getAll().every((asn) => Number.isInteger(asn))).toBe(true);
    expect(lookup.includes(null)).toBe(false);
  });

  it('recognises a known hosting ASN and not a residential one', () => {
    const lookup = createDatacenterAsnsLookup(fakeDb({}));

    // AS16509 is Amazon AWS; AS2856 is BT's UK consumer network.
    expect(lookup.includes(16509)).toBe(true);
    expect(lookup.includes(2856)).toBe(false);
  });

  it('includes every core ASN, so a regeneration cannot lose one', () => {
    const lookup = createDatacenterAsnsLookup(fakeDb({}));

    // AS48721 is Flyservers, which neither remote source lists.
    expect(lookup.includes(48721)).toBe(true);
    expect(CORE_DATACENTER_ASNS.filter(({ asn }) => !lookup.includes(asn))).toEqual([]);
  });

  it('adds the imported ASNs on reload, and drops them once they are gone', async () => {
    const rows: Rows = { imported_asns: [{ asn: 64512 }, { asn: 16509 }] };
    const lookup = createDatacenterAsnsLookup(fakeDb(rows));
    const shippedCount = lookup.size();

    // 16509 is already in the shipped list.
    await expect(lookup.reload()).resolves.toBe(shippedCount + 1);
    expect(lookup.includes(64512)).toBe(true);

    rows['imported_asns'] = [];
    await expect(lookup.reload()).resolves.toBe(shippedCount);
    expect(lookup.includes(64512)).toBe(false);
    expect(lookup.includes(16509)).toBe(true);
  });

  it('parses both source formats', () => {
    expect(parseAsnCsv('ASN,Entity\n16509,"Amazon, Inc."\nnot-a-number,x\n\n984\n')).toEqual([
      { asn: 16509, name: 'Amazon, Inc.' },
      { asn: 984, name: '' },
    ]);
    expect(parseAsnList('AS45090 # Tencent\n# comment\nas209588\n')).toEqual([
      { asn: 45090, name: 'Tencent' },
      { asn: 209588, name: '' },
    ]);
  });

  it('merges in order: first name wins, a blank name is filled, output sorted', () => {
    const { asns, stats } = mergeAsnEntries([
      {
        label: 'core',
        entries: [
          { asn: 200, name: 'Core name' },
          { asn: 100, name: '' },
        ],
      },
      {
        label: 'remote',
        entries: [
          { asn: 200, name: 'Remote name' },
          { asn: 100, name: 'Filled' },
          { asn: 0, name: 'invalid' },
        ],
      },
    ]);

    expect(asns).toEqual([
      { asn: 100, name: 'Filled' },
      { asn: 200, name: 'Core name' },
    ]);
    expect(stats[1]).toEqual({ label: 'remote', total: 3, added: 0, filledNames: 1 });
  });
});

describe('prototype keys are not rules', () => {
  /**
   * On a plain `{}` these keys find functions, and the total becomes NaN. Message text is lower-cased, so
   * `constructor` is the one to fear there. Field values aren't, so all of them are.
   */
  const PROTOTYPE_KEYS = [
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    '__proto__',
    'propertyIsEnumerable',
    'toLocaleString',
  ];

  it('bad-words scores a prototype key as 0, not as a function', async () => {
    const lookup = createBadWordsLookup(
      fakeDb({ bad_words: [{ language: 'en', word: 'viagra', score: 2 }] }),
    );
    await lookup.reload();

    for (const key of PROTOTYPE_KEYS) {
      const score = lookup.getScore('en', key);
      expect(typeof score).toBe('number');
      expect(score).toBe(0);
    }

    // The real rule still works.
    expect(lookup.getScore('en', 'viagra')).toBe(2);
  });

  it('bad-fields does not report a prototype key as a known bad field', async () => {
    const lookup = createBadFieldsLookup(
      fakeDb({
        bad_fields: [{ field_type: 'email-address', field_value: 'spam@example.com', score: 20 }],
      }),
    );
    await lookup.reload();

    const indexed = lookup.getAll();
    for (const key of PROTOTYPE_KEYS) {
      expect(typeof indexed[key]).toBe('undefined');
    }

    expect(indexed['spam@example.com']).toEqual({ score: 20 });
  });

  it('bad-web-hosts scores a prototype key as 0', async () => {
    const lookup = createBadWebHostsLookup(
      fakeDb({ bad_web_hosts: [{ fqdn: 'bad.example', score: 4, canBePartial: 0 }] }),
    );
    await lookup.reload();

    for (const key of PROTOTYPE_KEYS) {
      expect(lookup.getScore(key)).toBe(0);
    }
  });

  it('salutations scores a prototype key as 0', async () => {
    const lookup = createSalutationsLookup(
      fakeDb({ salutations: [{ language: 'en', phrase: 'dear', score: 0.5 }] }),
    );
    await lookup.reload();

    for (const key of PROTOTYPE_KEYS) {
      expect(lookup.getScore(key)).toBe(0);
    }

    expect(lookup.getScore('dear')).toBe(0.5);
  });

  it('countries treats a prototype key as an unknown country', async () => {
    const lookup = createCountriesLookup(
      fakeDb({
        countries: [
          { countryCode2: 'GB', countryCode3: 'GBR', countryName: 'United Kingdom', score: 0 },
        ],
      }),
    );
    await lookup.reload();

    for (const key of PROTOTYPE_KEYS) {
      expect(lookup.isValid(key)).toBe(false);
      expect(lookup.getCountry(key).countryCode2).toBe('XX');
      expect(lookup.isTainted(key)).toBe(false);
    }
  });

  it('regex-tests does not return a prototype key as a test', async () => {
    const lookup = createRegexTestsLookup(
      fakeDb({
        regex_tests: [
          {
            name: 'spam',
            regex: 'spam',
            score: 1,
            requiredMatchCount: 1,
            scan_fields: 0,
            scan_message: 1,
            scan_message_raw: 0,
          },
        ],
      }),
    );
    await lookup.reload();

    const tests = lookup.getTests();
    for (const key of PROTOTYPE_KEYS) {
      expect(typeof tests[key]).toBe('undefined');
    }
  });
});

describe('registry', () => {
  const emptyRows: Rows = {};

  it('exposes all fourteen lookups', () => {
    const registry = createLookupRegistry(fakeDb(emptyRows));

    expect(registry.reloadables).toHaveLength(14);
    expect(Object.keys(registry.lookups)).toHaveLength(14);
  });

  it('gives every lookup a reload period', () => {
    const registry = createLookupRegistry(fakeDb(emptyRows));

    for (const lookup of registry.reloadables) {
      expect(RELOAD_MINUTES[lookup.name]).toBeGreaterThan(0);
    }

    // The stagger is the point — no two lookups may share a period.
    const periods = Object.values(RELOAD_MINUTES);
    expect(new Set(periods).size).toBe(periods.length);
  });

  it('populates everything at boot — the cold-start fix', async () => {
    const registry = createLookupRegistry(
      fakeDb({
        bad_words: [{ language: 'en', word: 'viagra', score: 2 }],
        salutations: [{ language: 'en', phrase: 'dear', score: 0 }],
      }),
    );

    // Before loadAll, the DB-backed lookups are empty — which is exactly the ss2
    // state that scored spam as ham for the first 11–22 minutes after a restart.
    expect(registry.lookups.badWords.getScore('en', 'viagra')).toBe(0);

    const results = await registry.loadAll();

    expect(results).toHaveLength(14);
    expect(registry.lookups.badWords.getScore('en', 'viagra')).toBe(2);
    expect(registry.lookups.salutations.getSalutations()).toEqual(['dear']);
  });

  it('names the failing lookup when boot loading fails', async () => {
    const registry = createLookupRegistry(fakeDb(emptyRows, 'bad_words'));

    await expect(registry.loadAll()).rejects.toThrow(LookupLoadError);
    await expect(registry.loadAll()).rejects.toThrow(/bad-words/);
  });

  it('offsets each worker so a cluster does not stall in unison', () => {
    // Cron fires on wall-clock boundaries, so without the offset every worker
    // would reload the same lookup at the same instant and block its event loop
    // together. See docs/rule-lookups.md.
    expect(reloadSchedule(11, 0)).toBe('0 */11 * * * *');
    expect(reloadSchedule(11, 1)).toBe('10 */11 * * * *');
    expect(reloadSchedule(11, 2)).toBe('20 */11 * * * *');

    // Every worker keeps the same period — only the phase differs.
    for (let workerIndex = 0; workerIndex < 6; workerIndex += 1) {
      expect(reloadSchedule(19, workerIndex).endsWith('*/19 * * * *')).toBe(true);
    }
  });

  it('wraps offsets past six workers rather than emitting an invalid expression', () => {
    // A seconds field above 59 is not a cron expression at all, so the wrap is
    // load-bearing: worker 6 shares worker 0's slot, which is still six times
    // better than everything firing at once.
    expect(reloadSchedule(11, 6)).toBe('0 */11 * * * *');
    expect(reloadSchedule(11, 7)).toBe('10 */11 * * * *');

    for (let workerIndex = 0; workerIndex < 32; workerIndex += 1) {
      for (const minutes of Object.values(RELOAD_MINUTES)) {
        expect(validateCron(reloadSchedule(minutes, workerIndex))).toBe(true);
      }
    }
  });

  it('spaces the first six workers evenly across the minute', () => {
    const offsets = [0, 1, 2, 3, 4, 5].map((workerIndex) =>
      parseInt(reloadSchedule(11, workerIndex).split(' ')[0]!, 10),
    );

    expect(offsets).toEqual([0, 10, 20, 30, 40, 50]);
    expect(new Set(offsets).size).toBe(6);
    expect(WORKER_OFFSET_SECONDS * 6).toBe(60);
  });

  it('normalises the PM2 worker index, defaulting anything odd to 0', () => {
    expect(parseWorkerIndex('0')).toBe(0);
    expect(parseWorkerIndex('3')).toBe(3);
    expect(parseWorkerIndex(' 2 ')).toBe(2);
    // Unset outside PM2; the rest are the malformed values ss2 also guards.
    expect(parseWorkerIndex(undefined)).toBe(0);
    expect(parseWorkerIndex('')).toBe(0);
    expect(parseWorkerIndex('abc')).toBe(0);
    expect(parseWorkerIndex('-1')).toBe(0);
    expect(parseWorkerIndex('2x')).toBe(0);
  });

  it('stops cleanly even when never started', () => {
    const registry = createLookupRegistry(fakeDb(emptyRows));

    expect(() => {
      registry.stop();
      registry.stop();
    }).not.toThrow();
  });
});
