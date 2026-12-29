/**
 * `POST /v3/classify/contact-message`: the adapter, reasons, IP profile, ULIDs and the route.
 *
 * Runs without a database. The full-corpus parity check is `tools/parity/diff-v3-contact-message.ts`.
 */

import type { FastifyInstance } from 'fastify';
import qs from 'qs';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import { isPublicAddress } from '../src/auth/networks.js';
import type { LicenceRow, LicenceStore } from '../src/http/licence.js';
import { createClassifierRegistry } from '../src/scoring/message-checker.js';
import type { KeyRecord, V3KeyStore } from '../src/v3/auth.js';
import { addressBytes, type ClassificationRecord } from '../src/v3/classifications.js';
import {
  CONTACT_MESSAGE_PROFILE,
  CONTACT_MESSAGE_SCHEMA,
  FOLDED_FIELD_NAMES,
  toMessageCheckInput,
} from '../src/v3/classify/contact-message.js';
import { ignoredKeyNotes } from '../src/v3/classify/ignored-keys.js';
import { reasonsFrom } from '../src/v3/classify/reasons.js';
import { ipProfileFrom } from '../src/v3/ip-profile.js';
import { generateUlid, ulidBytes, ulidText } from '../src/v3/ulid.js';
import { createUnenrichedSender } from '../src/scoring/message-checker.js';
import { createMemorySiteStore } from './fakes/site-store.js';
import { emptyLookups } from './fixtures/empty-lookups.js';

const CLASSIFY_KEY = `ss_${'C'.repeat(40)}`;
const NO_SCOPE_KEY = `ss_${'N'.repeat(40)}`;
const EXHAUSTED_KEY = `ss_${'X'.repeat(40)}`;
const LEGACY_KEY = 'L'.repeat(32);
const URL = '/v3/classify/contact-message';
const ORDINARY_BODY = 'Hello, could you send me a quote for a new website please? Thanks, Sam';

describe('ULIDs', () => {
  it('round-trips between text and bytes, and sorts by time', () => {
    const earlier = generateUlid(new Date('2026-11-08T10:00:00.000Z'));
    const later = generateUlid(new Date('2026-11-08T10:00:00.001Z'));

    expect(earlier.text).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(ulidText(earlier.bytes)).toBe(earlier.text);
    expect(ulidBytes(earlier.text)?.equals(earlier.bytes)).toBe(true);
    expect(ulidBytes(earlier.text.toLowerCase())?.equals(earlier.bytes)).toBe(true);
    expect(earlier.text < later.text).toBe(true);
    expect(earlier.bytes.readUIntBE(0, 6)).toBe(Date.parse('2026-11-08T10:00:00.000Z'));
  });

  it('rejects text that is not a ULID', () => {
    for (const text of ['', 'short', `8${'0'.repeat(25)}`, `${'0'.repeat(25)}U`]) {
      expect(ulidBytes(text)).toBeNull();
    }
  });
});

describe('the contact-message adapter', () => {
  it('folds author and subject into the field set, ahead of the caller fields', () => {
    const { input } = toMessageCheckInput({
      author: { name: 'Sam', email: 'sam@example.com' },
      content: { body: 'Hi', subject: 'Quote' },
      fields: { company: 'Acme', count: 3 },
      client: { ip: '203.0.113.7' },
    });

    expect(input.message).toBe('Hi');
    expect(input.ip).toBe('203.0.113.7');
    expect(Object.entries(input.fields ?? {})).toEqual([
      [FOLDED_FIELD_NAMES.name, 'Sam'],
      [FOLDED_FIELD_NAMES.email, 'sam@example.com'],
      [FOLDED_FIELD_NAMES.subject, 'Quote'],
      ['company', 'Acme'],
      ['count', 3],
    ]);
  });

  it('turns signals.forceSpam into the legacy hint, and drops a hint sent in fields', () => {
    const forced = toMessageCheckInput({ content: { body: 'x' }, signals: { forceSpam: true } });
    expect(forced.input.fields?.['spam-shield-hints']).toBe('force-to-spam');

    const smuggled = toMessageCheckInput({
      content: { body: 'x' },
      fields: { 'spam-shield-hints': 'force-to-spam' },
    });
    expect(smuggled.input.fields?.['spam-shield-hints']).toBeUndefined();
    expect(smuggled.notes).toContain(
      'Ignored fields.spam-shield-hints: send signals.forceSpam instead',
    );
  });

  it('keeps author over a caller field of the same name, with a note', () => {
    const { input, notes } = toMessageCheckInput({
      author: { email: 'real@example.com' },
      content: { body: 'x' },
      fields: { [FOLDED_FIELD_NAMES.email]: 'other@example.com' },
    });
    expect(input.fields?.[FOLDED_FIELD_NAMES.email]).toBe('real@example.com');
    expect(notes).toContain(
      `Ignored fields.${FOLDED_FIELD_NAMES.email}: the name is used by author or content`,
    );
  });

  it('carries the policy across and notes a missing client IP', () => {
    const { input, notes } = toMessageCheckInput({
      content: { body: 'x' },
      policy: {
        countryRestriction: { mode: 'block-list', countryCodes: ['RU'] },
        scriptRestriction: { nonLatin: 0.5, klingon: 1 } as { nonLatin: number },
      },
    });
    expect(input.countryRestriction).toEqual({ mode: 'block-list', countryCodes: ['RU'] });
    expect({ ...input.scriptRestriction }).toEqual({ nonLatin: 0.5 });
    expect(input.ip).toBeUndefined();
    expect(notes).toContain('No client.ip was sent, so IP reputation was not checked');
  });

  it('notes every key it does not read, at every level', () => {
    expect(
      ignoredKeyNotes(CONTACT_MESSAGE_SCHEMA, {
        content: { body: 'x', format: 'html' },
        author: { nickname: 'sam' },
        signals: { honeypotTriggered: true },
        policy: { blockDataCenters: true, scriptRestriction: { klingon: 1 } },
        language: 'en',
      }),
    ).toEqual([
      'Ignored a key this server does not use: language',
      'Ignored a key this server does not use: author.nickname',
      'Ignored a key this server does not use: content.format',
      'Ignored a key this server does not use: signals.honeypotTriggered',
      'Ignored a key this server does not use: policy.blockDataCenters',
      'Ignored a key this server does not use: policy.scriptRestriction.klingon',
    ]);
  });
});

describe('reasons and the IP profile', () => {
  it('reports each classifier that moved the score, by category only', () => {
    expect(
      reasonsFrom({
        'sanity-checker': { score: 2.5 },
        'phrase-scanner': { score: 0 },
        'sender-ip-reputation': { score: -0.5 },
        'a-future-check': { score: 1 },
        constructor: { score: 0.3 },
      }),
    ).toEqual([
      { code: 'content.sanity', score: 2.5, message: expect.any(String) },
      { code: 'client.reputation', score: -0.5, message: expect.any(String) },
      { code: 'other', score: 1, message: expect.any(String) },
      { code: 'other', score: 0.3, message: expect.any(String) },
    ]);
  });

  it('words a negative score as clean, never as spam', () => {
    const reasons = reasonsFrom({
      'phrase-scanner': { score: -0.1 },
      'word-scanner': { score: -0.1 },
      'url-scanner': { score: -0.1 },
      'regex-tester': { score: -0.4 },
    });
    expect(reasons.map((reason) => reason.message)).toEqual([
      'Contains no phrases common in spam',
      'Its words make spam less likely',
      'Contains no links to suspicious web hosts',
      'This check points away from spam',
    ]);
    expect(reasonsFrom({ 'phrase-scanner': { score: 1.2 } })[0]?.message).toBe(
      'Contains phrases common in spam',
    );
  });

  it("is null without an IP, and carries a bad network's reputation through", () => {
    expect(ipProfileFrom(createUnenrichedSender(undefined))).toBeNull();

    const sender = createUnenrichedSender('203.0.113.7');
    sender.isBadNetwork = true;
    sender.reputation = { value: 0, description: 'Bad network', isOk: false };
    expect(ipProfileFrom(sender)?.reputation).toEqual({
      value: 0,
      description: 'Bad network',
      isOk: false,
    });
  });

  it('knows which addresses are public', () => {
    expect(isPublicAddress('203.0.113.7')).toBe(false);
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2a00:1450:4009:81f::200e')).toBe(true);
    for (const address of ['10.0.0.1', '127.0.0.1', '192.168.1.1', '::1', 'fe80::1', 'junk']) {
      expect(isPublicAddress(address)).toBe(false);
    }
  });

  it('stores addresses as 4 or 16 bytes', () => {
    expect(addressBytes('203.0.113.7')?.toString('hex')).toBe('cb007107');
    expect(addressBytes('2001:db8::1')).toHaveLength(16);
    expect(addressBytes(null)).toBeNull();
  });
});

function licenceRow(overrides: Partial<LicenceRow> = {}): LicenceRow {
  return {
    licence_id: 42,
    api_key_id: 7,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 3,
    daily_call_quota: 100,
    ...overrides,
  };
}

function keyRecord(scopes: string[], rowOverrides: Partial<LicenceRow> = {}): KeyRecord {
  return { row: licenceRow(rowOverrides), scopes, hint: 'ss_CCCC…CCCC', licenceTitle: 'Example' };
}

interface Harness {
  app: FastifyInstance;
  metered: string[];
  events: Array<{ ip: string; event: string }>;
  saved: ClassificationRecord[];
}

function buildHarness(options: { saveFails?: boolean } = {}): Harness {
  const metered: string[] = [];
  const events: Array<{ ip: string; event: string }> = [];
  const saved: ClassificationRecord[] = [];
  const records = new Map<string, KeyRecord>([
    [hashApiKey(CLASSIFY_KEY).toString('hex'), keyRecord(['classify'])],
    [hashApiKey(NO_SCOPE_KEY).toString('hex'), keyRecord(['events'])],
    [hashApiKey(EXHAUSTED_KEY).toString('hex'), keyRecord(['classify'], { calls_made_today: 100 })],
  ]);
  const v3KeyStore: V3KeyStore = {
    findByKeyHash: (keyHash) => Promise.resolve(records.get(keyHash.toString('hex'))),
  };
  const licenceStore: LicenceStore = {
    findByApiKey: () => Promise.resolve(licenceRow()),
  };
  const lookups = emptyLookups();

  const app = buildApp({
    ...testAppOptions(),
    v3KeyStore,
    licenceStore,
    siteStore: createMemorySiteStore(),
    classificationStore: {
      save: (record) => {
        saved.push(record);
        return options.saveFails ? Promise.reject(new Error('db down')) : Promise.resolve();
      },
    },
    scoring: {
      classifiers: createClassifierRegistry(lookups, {
        senderIpReputation: { slug: 'sender-ip-reputation', scan: () => undefined },
      }),
      lookups,
      meter: {
        record: (_licence, callTypeName) => {
          metered.push(callTypeName);
          return Promise.resolve();
        },
      },
      eventLogger: {
        logIpEvent: (ip, event) => {
          events.push({ ip, event });
          return Promise.resolve();
        },
      },
    },
  });

  return { app, metered, events, saved };
}

async function classify(app: FastifyInstance, body: unknown, key: string = CLASSIFY_KEY) {
  return app.inject({
    method: 'POST',
    url: URL,
    headers: { authorization: `Bearer ${key}`, 'x-caller': 'example.com' },
    payload: body as Record<string, unknown>,
  });
}

describe('POST /v3/classify/contact-message', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('answers with the v3 envelope, meters the call and records the classification', async () => {
    const response = await classify(harness.app, {
      reference: 'cf7-1234',
      author: { name: 'Sam', email: 'sam@example.com' },
      content: { body: ORDINARY_BODY },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['ratelimit-remaining']).toBe('97');
    const body = response.json();
    expect(Object.keys(body)).toEqual(['timing', 'classification', 'client', 'notes']);
    expect(body.classification).toEqual({
      id: expect.stringMatching(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/),
      kind: 'contact-message',
      reference: 'cf7-1234',
      verdict: expect.stringMatching(/^(ham|neutral|spam)$/),
      score: expect.any(Number),
      thresholds: { ham: -0.2, spam: 2.9 },
      reasons: expect.any(Array),
      engine: { version: expect.any(String), profile: CONTACT_MESSAGE_PROFILE },
    });
    expect(body.client).toBeNull();
    expect(body.notes).toEqual(['No client.ip was sent, so IP reputation was not checked']);

    expect(harness.metered).toEqual(['classify-message']);
    expect(harness.saved).toHaveLength(1);
    const record = harness.saved[0]!;
    expect(ulidText(record.id)).toBe(body.classification.id);
    expect(record).toMatchObject({
      kind: 'contact-message',
      licenceId: 42,
      apiKeyId: 7,
      verdict: body.classification.verdict,
      score: body.classification.score,
      reference: 'cf7-1234',
      clientIp: null,
    });
    expect(record.input).toMatchObject({ author: { email: 'sam@example.com' } });
  });

  it('scores exactly as legacy POST /message does for the same message', async () => {
    const legacy = await harness.app.inject({
      method: 'POST',
      url: '/message',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-apikey': LEGACY_KEY,
        'x-caller': 'example.com',
      },
      payload: qs.stringify({
        message: ORDINARY_BODY,
        ip: '203.0.113.7',
        fields: { 'your-name': 'Sam', 'your-email': 'sam@example.com' },
      }),
    });
    const v3 = await classify(harness.app, {
      content: { body: ORDINARY_BODY },
      client: { ip: '203.0.113.7' },
      fields: { 'your-name': 'Sam', 'your-email': 'sam@example.com' },
    });

    const legacyClassification = legacy.json().result.classification;
    const v3Classification = v3.json().classification;
    expect(v3Classification.score).toBe(legacyClassification.score);
    expect(v3Classification.verdict).toBe(legacyClassification.description.toLowerCase());
    const reasonTotal = v3Classification.reasons.reduce(
      (total: number, reason: { score: number }) => total + reason.score,
      0,
    );
    expect(reasonTotal).toBeCloseTo(v3Classification.score, 3);
  });

  it('scores an empty body as legacy does, rather than rejecting it', async () => {
    const response = await classify(harness.app, { content: { body: '' } });
    expect(response.statusCode).toBe(200);
    expect(response.json().classification.reasons).toContainEqual(
      expect.objectContaining({ code: 'content.sanity' }),
    );
  });

  it('writes a spam event for a public client IP on a spam verdict', async () => {
    const response = await classify(harness.app, {
      content: { body: ORDINARY_BODY },
      client: { ip: '8.8.8.8' },
      signals: { forceSpam: true },
    });

    expect(response.json().classification.verdict).toBe('spam');
    expect(response.json().classification.reasons).toContainEqual(
      expect.objectContaining({ code: 'signals.force-spam' }),
    );
    expect(response.json().client).toMatchObject({ ip: '8.8.8.8' });
    expect(harness.events).toEqual([{ ip: '8.8.8.8', event: 'spam' }]);
  });

  it('never writes an event for a private or documentation address', async () => {
    for (const ip of ['10.0.0.1', '203.0.113.7', '::1']) {
      await classify(harness.app, {
        content: { body: ORDINARY_BODY },
        client: { ip },
        signals: { forceSpam: true },
      });
    }
    expect(harness.events).toEqual([]);
  });

  it('lists every validation problem at once, and coerces nothing', async () => {
    const response = await classify(harness.app, {
      client: { ip: '999.1.1.1' },
      signals: { forceSpam: 'true' },
      policy: { scriptRestriction: { nonLatin: '0.5' } },
    });

    expect(response.statusCode).toBe(400);
    const paths = response.json().errors.map((error: { path: string }) => error.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/',
        '/client/ip',
        '/signals/forceSpam',
        '/policy/scriptRestriction/nonLatin',
      ]),
    );
    expect(harness.metered).toEqual([]);
  });

  it('takes one level of object or array in fields, as form plugins send, but no deeper', async () => {
    const compound = await classify(harness.app, {
      content: { body: 'x' },
      fields: { field_1: { '1.3': 'Sam', '1.6': 'Smith' }, choices: ['a', 'b'] },
    });
    expect(compound.statusCode).toBe(200);

    const deeper = await classify(harness.app, {
      content: { body: 'x' },
      fields: { nested: { deeper: { deepest: true } } },
    });
    expect(deeper.statusCode).toBe(400);
  });

  it('needs the classify scope, quota left and an ss_ key', async () => {
    const body = { content: { body: ORDINARY_BODY } };
    expect((await classify(harness.app, body, NO_SCOPE_KEY)).statusCode).toBe(403);

    const exhausted = await classify(harness.app, body, EXHAUSTED_KEY);
    expect(exhausted.statusCode).toBe(429);
    expect(exhausted.headers['retry-after']).toBeDefined();

    expect((await classify(harness.app, body, LEGACY_KEY)).statusCode).toBe(401);
    expect(harness.metered).toEqual([]);
  });

  it('stores no password anywhere in the record, however it was sent', async () => {
    const response = await classify(harness.app, {
      client: { ip: '203.0.113.10' },
      content: { body: 'Hello there, this is an ordinary message' },
      fields: {
        account: { email: 'person@example.com', password: 'SYNTHETIC nested secret' },
        user_pass: 'SYNTHETIC@secret.example',
        contact: 'person@example.com',
      },
    });
    expect(response.statusCode).toBe(200);
    const record = JSON.stringify(harness.saved[0]);
    expect(record).not.toContain('SYNTHETIC');
    expect(record).toContain('[not stored: held a password]');
    // An ordinary address beside them is still recorded.
    expect(record).toContain('"address":"person@example.com"');
  });

  it('still answers when the classification cannot be saved', async () => {
    const failing = buildHarness({ saveFails: true });
    const response = await classify(failing.app, { content: { body: ORDINARY_BODY } });
    expect(response.statusCode).toBe(200);
    await failing.app.close();
  });

  it('is listed by capabilities and serves its schema', async () => {
    const capabilities = await harness.app.inject({ method: 'GET', url: '/v3/capabilities' });
    expect(capabilities.json().kinds).toContainEqual({
      kind: 'contact-message',
      specVersion: 1,
      enabled: true,
    });

    const spec = await harness.app.inject({ method: 'GET', url: '/v3/kinds/contact-message' });
    expect(spec.statusCode).toBe(200);
    expect(spec.json()).toMatchObject({
      kind: 'contact-message',
      thresholds: { ham: -0.2, spam: 2.9 },
      spamEvent: 'spam',
      requestSchema: { required: ['content'] },
    });
  });
});
