/**
 * Classification retention: the scrub of stored requests, the batch runner, and the per-account
 * `store_inputs` opt-out. See `docs/privacy.md`.
 *
 * Runs without a database; the knex stores are driven through minimal fakes.
 */

import type { Knex } from 'knex';
import { applyLicenceRow, emptyLicence, type LicenceRow } from '../src/http/licence.js';
import { createClassificationStore, type ClassificationRecord } from '../src/v3/classifications.js';
import {
  hashValue,
  networkBytes,
  networkOf,
  SCRUB_VERSION,
  scrubDetail,
  scrubDueClassifications,
  scrubEmail,
  scrubInput,
  scrubRow,
  UNREADABLE_MARKER,
  type ScrubCandidate,
  type ScrubbedRow,
  type OutdatedRow,
  type ScrubStore,
} from '../src/v3/retention.js';

const SALT = 'unit-test-salt-0123456789abcdef0123456789';
const OTHER_SALT = 'another-salt-0123456789abcdef0123456789ab';

const CONTACT_REQUEST = {
  reference: 'form-7',
  client: { ip: '203.0.113.77', userAgent: 'Mozilla/5.0', acceptLanguage: 'en-GB' },
  author: { name: 'Jane Smith', email: ' Jane.Smith@Example.co.uk ' },
  content: { body: 'Please call me on 07700 900123', subject: 'Quote', format: 'text' },
  fields: { phone: 7700900123, newsletter: true, notes: null, tags: ['a', 'b'] },
  signals: { forceSpam: false },
  policy: { countryRestriction: { mode: 'block-list', countryCodes: ['RU'] } },
  surprise: 'an unknown key',
};

describe('hashValue', () => {
  it('is stable for a salt and differs between salts', () => {
    expect(hashValue('x', SALT)).toBe(hashValue('x', SALT));
    expect(hashValue('x', SALT)).not.toBe(hashValue('x', OTHER_SALT));
    expect(hashValue('x', SALT)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('networkOf and networkBytes', () => {
  it('keeps an IPv4 /24 and an IPv6 /48', () => {
    expect(networkOf('203.0.113.77')).toBe('203.0.113.0/24');
    expect(networkOf('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(networkOf('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
    expect(networkOf('not an address')).toBeNull();
  });

  it('zeroes the host bytes', () => {
    expect([...networkBytes(Buffer.from([203, 0, 113, 77]))!]).toEqual([203, 0, 113, 0]);
    const ipv6 = Buffer.from('20010db8abcd00120000000000000001', 'hex');
    expect(networkBytes(ipv6)!.toString('hex')).toBe('20010db8abcd00000000000000000000');
    expect(networkBytes(null)).toBeNull();
    expect(networkBytes(Buffer.from([1, 2, 3]))).toBeNull();
  });
});

describe('scrubInput', () => {
  const scrubbed = scrubInput(CONTACT_REQUEST, SALT) as Record<string, Record<string, unknown>>;

  it('keeps the email domain and hashes the normalised address', () => {
    expect(scrubbed['author']!['email']).toEqual({
      hash: hashValue('jane.smith@example.co.uk', SALT),
      domain: 'example.co.uk',
    });
  });

  it("keeps the IP's network and hashes the address", () => {
    expect(scrubbed['client']!['ip']).toEqual({
      hash: hashValue('203.0.113.77', SALT),
      network: '203.0.113.0/24',
    });
  });

  it('hashes names, free text and form values, numbers included', () => {
    expect(scrubbed['author']!['name']).toEqual({ hash: hashValue('Jane Smith', SALT) });
    expect(scrubbed['content']!['body']).toEqual({
      hash: hashValue('Please call me on 07700 900123', SALT),
    });
    expect(scrubbed['fields']!['phone']).toEqual({ hash: hashValue('7700900123', SALT) });
    expect(scrubbed['fields']!['tags']).toEqual([
      { hash: hashValue('a', SALT) },
      { hash: hashValue('b', SALT) },
    ]);
  });

  it('keeps booleans, nulls, the reference, client metadata, signals and policy', () => {
    expect(scrubbed['fields']!['newsletter']).toBe(true);
    expect(scrubbed['fields']!['notes']).toBeNull();
    expect(scrubbed['reference']).toBe('form-7');
    expect(scrubbed['client']!['userAgent']).toBe('Mozilla/5.0');
    expect(scrubbed['client']!['acceptLanguage']).toBe('en-GB');
    expect(scrubbed['content']!['format']).toBe('text');
    expect(scrubbed['signals']).toEqual({ forceSpam: false });
    expect(scrubbed['policy']).toEqual(CONTACT_REQUEST.policy);
  });

  it('hashes a key it does not know', () => {
    expect(scrubbed['surprise']).toEqual({ hash: hashValue('an unknown key', SALT) });
  });

  it('leaves no personal value anywhere in the result', () => {
    const text = JSON.stringify(scrubbed);
    for (const personal of ['Jane', 'Smith', '07700', '203.0.113.77', '7700900123']) {
      expect(text).not.toContain(personal);
    }
  });
});

describe('scrubDetail', () => {
  it('replaces email addresses and keeps rule-level detail', () => {
    const detail = {
      classifiers: {
        'suspicious-email-address-scanner': {
          score: 1,
          addresses: [{ address: 'bot@spam.example', score: 1, count: 1 }],
        },
        'url-scanner': { score: 0.5, urls: [{ url: 'spam.example', count: 1, score: 0.5 }] },
      },
      notes: ['Sender domain "spam.example" is tainted'],
    };
    expect(scrubDetail(detail, SALT)).toEqual({
      classifiers: {
        'suspicious-email-address-scanner': {
          score: 1,
          addresses: [
            {
              address: { hash: hashValue('bot@spam.example', SALT), domain: 'spam.example' },
              score: 1,
              count: 1,
            },
          ],
        },
        'url-scanner': detail.classifiers['url-scanner'],
      },
      notes: detail.notes,
    });
  });
});

describe('scrubDetail on text that is more than an address', () => {
  const scrubText = (text: string) => JSON.stringify(scrubDetail({ value: text }, SALT));

  it.each([
    ['a sentence', 'Hello, please write to person@example.com about SECRET'],
    ['a compound field', '{"email":"person@example.com","note":"SECRET words"}'],
    ['a compound field without spaces', '{"email":"person@example.com","note":"SECRET"}'],
    [
      'a note quoting the rest of a field',
      'Sender domain "a.example, SECRET x.example" is tainted',
    ],
    ['a note quoting lines', 'Sender domain "a.example\nSECRET x.example" is tainted'],
  ])('keeps nothing of %s', (unusedName, text) => {
    expect(scrubText(text)).toMatch(/^\{"value":\{"hash":"[0-9a-f]{64}"\}\}$/);
  });

  it('gives the same result when it is run again', () => {
    const once = scrubDetail(
      { address: 'person@example.com', other: 'x person@example.com' },
      SALT,
    );
    expect(scrubDetail(once, SALT)).toEqual(once);
  });

  it('keeps an international domain', () => {
    expect(scrubEmail('person@münchen.example', SALT).domain).toBe('münchen.example');
  });
});

describe('scrubRow', () => {
  const candidate: ScrubCandidate = {
    id: Buffer.from('01', 'hex'),
    input: JSON.stringify({ author: { email: 'a@b.example' } }),
    detail: JSON.stringify({ notes: [] }),
    clientIpBin: Buffer.from([198, 51, 100, 9]),
  };

  it('scrubs both JSON columns and masks the address', () => {
    const { row, isReadable } = scrubRow(candidate, SALT);
    expect(isReadable).toBe(true);
    expect(JSON.parse(row.input!)).toEqual({
      author: { email: { hash: hashValue('a@b.example', SALT), domain: 'b.example' } },
    });
    expect([...row.clientIpBin!]).toEqual([198, 51, 100, 0]);
  });

  it('accepts a column the driver already parsed', () => {
    const { row } = scrubRow({ ...candidate, input: { author: { name: 'Al' } } }, SALT);
    expect(JSON.parse(row.input!)).toEqual({ author: { name: { hash: hashValue('Al', SALT) } } });
  });

  it('replaces unreadable JSON with a marker and reports it', () => {
    const { row, isReadable } = scrubRow({ ...candidate, input: '{not json' }, SALT);
    expect(isReadable).toBe(false);
    expect(JSON.parse(row.input!)).toEqual(UNREADABLE_MARKER);
  });

  it('keeps a null column null', () => {
    const { row } = scrubRow({ ...candidate, input: null, clientIpBin: null }, SALT);
    expect(row.input).toBeNull();
    expect(row.clientIpBin).toBeNull();
  });
});

/** A ScrubStore over an array, recording each call. */
function memoryScrubStore(candidates: ScrubCandidate[], outdatedRows: OutdatedRow[] = []) {
  const pending = [...candidates];
  const outdated = [...outdatedRows];
  const rescrubbed: Array<Pick<ScrubbedRow, 'id' | 'detail'>> = [];
  const cutoffs: Date[] = [];
  const saved: Array<{ rows: readonly ScrubbedRow[]; scrubbedAt: Date }> = [];
  const store: ScrubStore = {
    findDue: (cutoff, limit) => {
      cutoffs.push(cutoff);
      return Promise.resolve(pending.splice(0, limit));
    },
    saveScrubbed: (rows, scrubbedAt) => {
      saved.push({ rows, scrubbedAt });
      return Promise.resolve();
    },
    findOutdated: (limit) => Promise.resolve(outdated.splice(0, limit)),
    saveRescrubbed: (rows) => {
      rescrubbed.push(...rows);
      return Promise.resolve();
    },
  };
  return { store, cutoffs, saved, rescrubbed };
}

describe('scrubDueClassifications', () => {
  const now = new Date('2026-11-16T12:00:00Z');
  const candidates = [0, 1, 2, 3, 4].map((index) => ({
    id: Buffer.from([index]),
    input: index === 3 ? 'broken' : JSON.stringify({ author: { name: `Person ${index}` } }),
    detail: null,
    clientIpBin: null,
  }));

  it('works through every due row in batches and counts the unreadable ones', async () => {
    const { store, cutoffs, saved } = memoryScrubStore(candidates);
    const outcome = await scrubDueClassifications(store, {
      retentionDays: 30,
      salt: SALT,
      now,
      batchSize: 2,
    });
    expect(outcome).toEqual({ scrubbed: 5, rescrubbed: 0, unreadable: 1 });
    expect(saved.map((batch) => batch.rows.length)).toEqual([2, 2, 1]);
    expect(saved.every((batch) => batch.scrubbedAt === now)).toBe(true);
    expect(cutoffs[0]).toEqual(new Date('2026-10-17T12:00:00Z'));
  });

  it('stops after one read when nothing is due', async () => {
    const { store, cutoffs, saved } = memoryScrubStore([]);
    const outcome = await scrubDueClassifications(store, { retentionDays: 30, salt: SALT, now });
    expect(outcome).toEqual({ scrubbed: 0, rescrubbed: 0, unreadable: 0 });
    expect(cutoffs).toHaveLength(1);
    expect(saved).toHaveLength(0);
  });

  it('scrubs the detail of rows done under older rules again, in batches', async () => {
    const outdated = [0, 1, 2].map((index) => ({
      id: Buffer.from([index]),
      detail:
        index === 2 ? null : JSON.stringify({ address: `write to person@example.com ${index}` }),
    }));
    const { store, saved, rescrubbed } = memoryScrubStore([], outdated);
    const outcome = await scrubDueClassifications(store, {
      retentionDays: 30,
      salt: SALT,
      now,
      batchSize: 2,
    });
    expect(outcome).toEqual({ scrubbed: 0, rescrubbed: 3, unreadable: 0 });
    expect(saved).toHaveLength(0);
    expect(rescrubbed).toHaveLength(3);
    expect(rescrubbed[2]?.detail).toBeNull();
    expect(JSON.stringify(rescrubbed)).not.toContain('person');
  });
});

describe('store_inputs', () => {
  const row: LicenceRow = {
    licence_id: 1,
    api_key_id: 2,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 0,
    daily_call_quota: 10,
  };

  it('defaults to storing, and follows the column when present', () => {
    const cases: Array<[number | undefined, boolean]> = [
      [undefined, true],
      [1, true],
      [0, false],
    ];
    for (const [column, expected] of cases) {
      const licence = emptyLicence();
      applyLicenceRow(
        licence,
        column === undefined ? row : { ...row, store_inputs: column },
        'key',
        'example.com',
      );
      expect(licence.storeInputs).toBe(expected);
    }
  });

  /** A knex stand-in that records the one insert the store makes. */
  function capturingDb(inserted: Array<Record<string, unknown>>): Knex {
    const table = () => ({
      insert: (insertedRow: Record<string, unknown>) => {
        inserted.push(insertedRow);
        return Promise.resolve([]);
      },
    });
    return table as unknown as Knex;
  }

  const record: ClassificationRecord = {
    id: Buffer.from('0123456789abcdef0123456789abcdef', 'hex'),
    kind: 'comment',
    licenceId: 1,
    apiKeyId: 2,
    siteId: null,
    createdAt: new Date('2026-11-16T12:00:00Z'),
    verdict: 'ham',
    score: -0.3,
    profile: 'comment@1',
    clientIp: '203.0.113.77',
    reference: null,
    input: { author: { email: 'a@b.example' }, content: { body: 'Hello there' } },
    detail: { notes: [] },
    storeInputs: true,
  };

  it('stores the request as sent by default', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    await createClassificationStore(capturingDb(inserted), SALT).save(record);
    expect(JSON.parse(inserted[0]!['input'] as string)).toEqual(record.input);
    expect([...(inserted[0]!['client_ip_bin'] as Buffer)]).toEqual([203, 0, 113, 77]);
    expect(inserted[0]!['scrubbed_at']).toBeNull();
    expect(inserted[0]!['scrub_version']).toBeNull();
  });

  it('stores an opted-out account scrubbed and stamped', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    await createClassificationStore(capturingDb(inserted), SALT).save({
      ...record,
      storeInputs: false,
    });
    expect(JSON.parse(inserted[0]!['input'] as string)).toEqual(scrubInput(record.input, SALT));
    expect([...(inserted[0]!['client_ip_bin'] as Buffer)]).toEqual([203, 0, 113, 0]);
    expect(inserted[0]!['scrubbed_at']).toBe(record.createdAt);
    expect(inserted[0]!['scrub_version']).toBe(SCRUB_VERSION);
  });
});
