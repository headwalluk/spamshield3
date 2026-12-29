/**
 * The v3 kinds added on the shared framework: `comment`, `forum-post` and `ip`, the markup
 * reduction, `policy.allowLinks`, and the call-type boot check. See `docs/api-v3.md` (*Routes*).
 */

import type { FastifyInstance } from 'fastify';
import type { Knex } from 'knex';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { hashApiKey } from '../src/auth/api-keys.js';
import type { LicenceRow, LicenceStore } from '../src/http/licence.js';
import { ServiceRegistry } from '../src/http/metering.js';
import type { AllowListManager } from '../src/reputation/allow-list.js';
import type { IpReputation } from '../src/reputation/types.js';
import { createClassifierRegistry } from '../src/scoring/message-checker.js';
import type { KeyRecord, V3KeyStore } from '../src/v3/auth.js';
import type { ClassificationRecord } from '../src/v3/classifications.js';
import { ipVerdictFor } from '../src/v3/classify/ip.js';
import { toScorableText } from '../src/v3/classify/markup.js';
import { KIND_HANDLERS } from '../src/v3/kinds.js';
import { createMemorySiteStore } from './fakes/site-store.js';
import { emptyLookups } from './fixtures/empty-lookups.js';

const CLASSIFY_KEY = `ss_${'C'.repeat(40)}`;
const ORDINARY_BODY = 'Thanks for writing this up, it helped me fix my own installation today.';
const LINKED_BODY = `${ORDINARY_BODY} More at https://example.org/notes`;
const SHORTENER_HOST = 'abc.io';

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

function reputationFor(address: string, overrides: Partial<IpReputation> = {}): IpReputation {
  return {
    ipAddress: address,
    country: 'GB',
    country3: 'GBR',
    countryName: 'United Kingdom',
    continent: 'EU',
    continentName: 'Europe',
    city: null,
    geoSource: 'MaxMind',
    asn: 5089,
    asnOrg: 'Virgin Media Limited',
    isDataCenter: false,
    isAlwaysAllowed: false,
    isSpammer: false,
    isHeavySpammer: false,
    isLoginBruteForcer: false,
    isNetworkAbuser: false,
    isVulnProber: false,
    isHardBlocked: false,
    isBadNetwork: false,
    score: { value: 1, description: 'Perfect', isOk: true },
    isCountryTainted: false,
    latitude: 0,
    longitude: 0,
    trustedSource: null,
    ...overrides,
  };
}

interface Harness {
  app: FastifyInstance;
  metered: string[];
  saved: ClassificationRecord[];
  lookedUp: string[];
}

interface HarnessOptions {
  scopes?: string[];
  licence?: Partial<LicenceRow>;
}

function buildHarness(
  reputations: Record<string, Partial<IpReputation>> = {},
  options: HarnessOptions = {},
): Harness {
  const metered: string[] = [];
  const saved: ClassificationRecord[] = [];
  const lookedUp: string[] = [];
  const record: KeyRecord = {
    row: licenceRow(options.licence),
    scopes: options.scopes ?? ['classify'],
    hint: 'ss_CCCC…CCCC',
    licenceTitle: 'Example',
  };
  const v3KeyStore: V3KeyStore = {
    findByKeyHash: (keyHash) =>
      Promise.resolve(keyHash.equals(hashApiKey(CLASSIFY_KEY)) ? record : undefined),
  };
  const licenceStore: LicenceStore = { findByApiKey: () => Promise.resolve(licenceRow()) };
  const meter = {
    record: (_licence: unknown, callTypeName: string) => {
      metered.push(callTypeName);
      return Promise.resolve();
    },
  };
  const baseLookups = emptyLookups();
  const lookups = {
    ...baseLookups,
    badWebHosts: {
      ...baseLookups.badWebHosts,
      looksLikeAnUnknownShortener: (fqdn: string | null | undefined) => fqdn === SHORTENER_HOST,
    },
  };

  const app = buildApp({
    ...testAppOptions(),
    v3KeyStore,
    licenceStore,
    siteStore: createMemorySiteStore(),
    classificationStore: {
      save: (classification) => {
        saved.push(classification);
        return Promise.resolve();
      },
    },
    scoring: {
      classifiers: createClassifierRegistry(lookups, {
        senderIpReputation: { slug: 'sender-ip-reputation', scan: () => undefined },
      }),
      lookups,
      meter,
      eventLogger: { logIpEvent: () => Promise.resolve() },
    },
    reputationRoutes: {
      reputation: {
        getIpAddressReputation: (address) => {
          lookedUp.push(address);
          return Promise.resolve(reputationFor(address, reputations[address]));
        },
      },
      eventLogger: { logIpEvent: () => Promise.resolve() },
      allowList: {} as AllowListManager,
      meter,
      auditReset: () => undefined,
    },
  });

  return { app, metered, saved, lookedUp };
}

async function post(app: FastifyInstance, path: string, body: unknown) {
  return app.inject({
    method: 'POST',
    url: `/v3/classify/${path}`,
    headers: { authorization: `Bearer ${CLASSIFY_KEY}`, 'x-caller': 'example.com' },
    payload: body as Record<string, unknown>,
  });
}

/** The score each reason code contributed, by code. */
function reasonScores(response: { json: () => unknown }): Record<string, number | null> {
  const body = response.json() as {
    classification: { reasons: Array<{ code: string; score: number | null }> };
  };
  return Object.fromEntries(
    body.classification.reasons.map((reason) => [reason.code, reason.score]),
  );
}

describe('markup reduction', () => {
  it('leaves plain text alone', () => {
    expect(toScorableText('<b>hi</b> & https://x.example', 'text')).toBe(
      '<b>hi</b> & https://x.example',
    );
  });

  it('strips HTML, decodes entities and appends anchor targets', () => {
    expect(
      toScorableText(
        '<p>Great <a href="https://shop.example/buy?a=1&amp;b=2">offer</a> &lt;3</p><br>Bye',
        'html',
      ),
    ).toBe('Great offer <3\n\nBye\nhttps://shop.example/buy?a=1&b=2');
  });

  it('does not repeat a target already in the text', () => {
    expect(toScorableText("<a href='https://x.example'>https://x.example</a>", 'html')).toBe(
      'https://x.example',
    );
  });

  it('writes markdown links as their text and target', () => {
    expect(
      toScorableText(
        'See [the docs](https://docs.example "Docs") and ![logo](https://i.example/l.png)',
        'markdown',
      ),
    ).toBe('See the docs https://docs.example and logo https://i.example/l.png');
  });

  it('removes BBCode tags and keeps link targets', () => {
    expect(
      toScorableText(
        '[b]Cheap[/b] [url=https://pills.example]click[/url] [url]https://two.example[/url]',
        'bbcode',
      ),
    ).toBe('Cheap click  https://two.example \nhttps://pills.example');
  });

  it('stays fast on pathological input', () => {
    const started = Date.now();
    for (const format of ['html', 'markdown', 'bbcode'] as const) {
      toScorableText('<'.repeat(100_000), format);
      toScorableText('['.repeat(100_000), format);
      toScorableText('[a](' + '('.repeat(100_000), format);
      toScorableText('<a href='.repeat(10_000), format);
    }
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('POST /v3/classify/comment and forum-post', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('answers with the v3 envelope, meters and stores under its own kind', async () => {
    const response = await post(harness.app, 'comment', {
      reference: 'wp-comment-9',
      author: { name: 'Sam', email: 'sam@example.com' },
      content: { body: ORDINARY_BODY },
      context: { postUrl: 'https://example.com/post', parentId: 12 },
      signals: { isLoggedIn: false, priorApprovedCount: 3 },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.classification).toMatchObject({
      kind: 'comment',
      reference: 'wp-comment-9',
      thresholds: { ham: -0.2, spam: 2.9 },
      engine: { profile: 'comment@1' },
    });
    expect(body.notes).toEqual(['No client.ip was sent, so IP reputation was not checked']);
    expect(harness.metered).toEqual(['classify-comment']);
    expect(harness.saved[0]).toMatchObject({ kind: 'comment', profile: 'comment@1' });
  });

  it('scores the same as contact-message for a plain-text body', async () => {
    const request = {
      author: { name: 'Sam', email: 'sam@example.com' },
      content: { body: LINKED_BODY },
    };
    const contact = (await post(harness.app, 'contact-message', request)).json();
    const comment = (await post(harness.app, 'comment', request)).json();
    const forumPost = (await post(harness.app, 'forum-post', request)).json();
    expect(comment.classification.score).toBe(contact.classification.score);
    expect(forumPost.classification.score).toBe(contact.classification.score);
  });

  it('scores the links inside HTML, and the author URL', async () => {
    const linked = await post(harness.app, 'comment', {
      content: {
        body: `<p>${ORDINARY_BODY} <a href="https://example.org/a">here</a></p>`,
        format: 'html',
      },
    });
    expect(reasonScores(linked)['content.links']).toBe(1.3);

    const authorUrl = await post(harness.app, 'comment', {
      author: { url: 'https://example.org/me' },
      content: { body: ORDINARY_BODY },
    });
    expect(reasonScores(authorUrl)['content.links']).toBe(1.3);
  });

  it('waives the flat link score with allowLinks, for the body only', async () => {
    const allowed = await post(harness.app, 'comment', {
      content: { body: LINKED_BODY },
      policy: { allowLinks: true },
    });
    expect(reasonScores(allowed)['content.links']).toBeUndefined();

    const authorUrl = await post(harness.app, 'comment', {
      author: { url: 'https://example.org/me' },
      content: { body: LINKED_BODY },
      policy: { allowLinks: true },
    });
    expect(reasonScores(authorUrl)['content.links']).toBe(1.3);

    const shortener = await post(harness.app, 'forum-post', {
      content: { body: `${ORDINARY_BODY} https://${SHORTENER_HOST}/x` },
      policy: { allowLinks: true },
    });
    expect(reasonScores(shortener)['content.links']).toBe(2);
  });

  it('does not honour allowLinks on contact-message, and says so', async () => {
    const response = await post(harness.app, 'contact-message', {
      content: { body: LINKED_BODY },
      policy: { allowLinks: true },
    });
    expect(reasonScores(response)['content.links']).toBe(1.3);
    expect(response.json().notes).toContain(
      'Ignored a key this server does not use: policy.allowLinks',
    );
  });

  it('folds the forum-post title in, and reduces BBCode', async () => {
    const response = await post(harness.app, 'forum-post', {
      content: {
        title: 'Read https://example.org/t',
        body: `${ORDINARY_BODY} [url=https://example.net/b]link[/url]`,
        format: 'bbcode',
      },
      context: { forum: 'General', threadId: 'abc', isNewThread: true },
    });
    expect(response.statusCode).toBe(200);
    expect(reasonScores(response)['content.links']).toBe(2.6);
    expect(harness.metered).toEqual(['classify-forum-post']);
  });

  it('refuses a format the kind does not take, and notes keys from another kind', async () => {
    const bbcode = await post(harness.app, 'comment', {
      content: { body: ORDINARY_BODY, format: 'bbcode' },
    });
    expect(bbcode.statusCode).toBe(400);

    const titled = await post(harness.app, 'comment', {
      content: { body: ORDINARY_BODY, title: 'Hello' },
    });
    expect(titled.json().notes).toContain('Ignored a key this server does not use: content.title');
  });

  it('publishes each kind in capabilities and at /v3/kinds', async () => {
    const capabilities = (await harness.app.inject({ url: '/v3/capabilities' })).json();
    expect(capabilities.kinds.map((kind: { kind: string }) => kind.kind)).toEqual([
      'contact-message',
      'comment',
      'forum-post',
      'registration',
      'ip',
    ]);

    const spec = (await harness.app.inject({ url: '/v3/kinds/forum-post' })).json();
    expect(spec.policy).toEqual(['countryRestriction', 'scriptRestriction', 'allowLinks']);
    expect(spec.requestSchema.properties.content.properties.format.enum).toContain('bbcode');
  });
});

describe('POST /v3/classify/ip', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness({
      '198.51.100.20': { isHeavySpammer: true, isSpammer: true },
      '198.51.100.21': { isSpammer: true },
    });
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('answers one address with a classification and the IP profile', async () => {
    const response = await post(harness.app, 'ip', { ip: '198.51.100.20', reference: 'r1' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, max-age=300');
    const body = response.json();
    expect(Object.keys(body)).toEqual(['timing', 'classification', 'ip', 'notes']);
    expect(body.classification).toEqual({
      id: null,
      kind: 'ip',
      reference: 'r1',
      verdict: 'spam',
      score: null,
      thresholds: null,
      reasons: [{ code: 'client.heavy-spammer', score: null, message: expect.any(String) }],
      engine: { version: expect.any(String), profile: 'ip@1' },
    });
    expect(body.ip).toMatchObject({ ip: '198.51.100.20', country: 'GB', isHeavySpammer: true });
    expect(harness.metered).toEqual(['ip-reputation']);
    expect(harness.saved).toHaveLength(0);
  });

  it('answers a batch in request order, looking up and metering each address once', async () => {
    const response = await post(harness.app, 'ip', {
      ips: ['198.51.100.21', '198.51.100.22', '198.51.100.21'],
    });

    expect(response.statusCode).toBe(200);
    const verdicts = response
      .json()
      .results.map((result: { classification: { verdict: string }; ip: { ip: string } }) => [
        result.ip.ip,
        result.classification.verdict,
      ]);
    expect(verdicts).toEqual([
      ['198.51.100.21', 'neutral'],
      ['198.51.100.22', 'ham'],
      ['198.51.100.21', 'neutral'],
    ]);
    expect(harness.lookedUp).toEqual(['198.51.100.21', '198.51.100.22']);
    expect(harness.metered).toEqual(['ip-reputation', 'ip-reputation']);
  });

  it('refuses neither, both, a bad address and an oversized batch', async () => {
    for (const body of [
      {},
      { ip: '198.51.100.1', ips: ['198.51.100.2'] },
      { ip: '198.51.100.300' },
      { ips: Array.from({ length: 101 }, (_unused, index) => `198.51.100.${index % 250}`) },
    ]) {
      const response = await post(harness.app, 'ip', body);
      expect(response.statusCode).toBe(400);
    }
    expect(harness.metered).toEqual([]);
  });
});

describe('access to the new classify routes', () => {
  const NEW_KINDS = ['comment', 'forum-post', 'ip'];
  const BODIES: Record<string, unknown> = {
    comment: { content: { body: ORDINARY_BODY } },
    'forum-post': { content: { body: ORDINARY_BODY } },
    ip: { ip: '198.51.100.30' },
  };

  it.each(NEW_KINDS)('%s refuses no key, a legacy key and a key without classify', async (kind) => {
    const harness = buildHarness({}, { scopes: ['provision'] });
    await harness.app.ready();

    const anonymous = await harness.app.inject({
      method: 'POST',
      url: `/v3/classify/${kind}`,
      payload: BODIES[kind] as Record<string, unknown>,
    });
    const legacy = await harness.app.inject({
      method: 'POST',
      url: `/v3/classify/${kind}`,
      headers: { authorization: `Bearer ${'L'.repeat(32)}` },
      payload: BODIES[kind] as Record<string, unknown>,
    });
    const unscoped = await post(harness.app, kind, BODIES[kind]);

    expect([anonymous.statusCode, legacy.statusCode, unscoped.statusCode]).toEqual([401, 401, 403]);
    expect(harness.metered).toEqual([]);
    expect(harness.lookedUp).toEqual([]);
    await harness.app.close();
  });

  it.each(NEW_KINDS)('%s refuses a key with no calls left', async (kind) => {
    const harness = buildHarness({}, { licence: { calls_made_today: 100 } });
    await harness.app.ready();

    const response = await post(harness.app, kind, BODIES[kind]);

    expect(response.statusCode).toBe(429);
    expect(harness.metered).toEqual([]);
    await harness.app.close();
  });

  it('refuses an ip batch bigger than the calls left, before any lookup', async () => {
    const harness = buildHarness({}, { licence: { calls_made_today: 98 } });
    await harness.app.ready();

    const tooMany = await post(harness.app, 'ip', {
      ips: ['198.51.100.31', '198.51.100.32', '198.51.100.33'],
    });
    expect(tooMany.statusCode).toBe(429);
    expect(tooMany.headers['retry-after']).toBeDefined();
    expect(harness.lookedUp).toEqual([]);
    expect(harness.metered).toEqual([]);

    const fits = await post(harness.app, 'ip', {
      ips: ['198.51.100.31', '198.51.100.32', '198.51.100.31'],
    });
    expect(fits.statusCode).toBe(200);
    expect(harness.metered).toHaveLength(2);
    await harness.app.close();
  });
});

describe('the ip verdict', () => {
  const verdictOf = (overrides: Partial<IpReputation>): string =>
    ipVerdictFor(reputationFor('198.51.100.9', overrides)).verdict;

  it('maps reputation onto ham, neutral and spam', () => {
    expect(verdictOf({})).toBe('ham');
    expect(verdictOf({ isSpammer: true })).toBe('neutral');
    expect(verdictOf({ score: { value: 0.4, description: 'Poor', isOk: false } })).toBe('neutral');
    expect(verdictOf({ isHeavySpammer: true, isSpammer: true })).toBe('spam');
    expect(
      verdictOf({
        isBadNetwork: true,
        score: { value: 0, description: 'Bad network', isOk: false },
      }),
    ).toBe('spam');
  });

  it('lets an allow beat abuse, but never a hard block', () => {
    expect(
      verdictOf({ trustedSource: 'Cloudflare DNS', isAlwaysAllowed: true, isSpammer: true }),
    ).toBe('ham');
    expect(verdictOf({ isAlwaysAllowed: true, isHeavySpammer: true })).toBe('ham');
    expect(verdictOf({ isHardBlocked: true, trustedSource: 'Cloudflare DNS' })).toBe('spam');
  });

  it('gives each flag its own reason, once', () => {
    const { reasons } = ipVerdictFor(
      reputationFor('198.51.100.9', {
        isHeavySpammer: true,
        isSpammer: true,
        isBadNetwork: true,
        score: { value: 0, description: 'Bad network', isOk: false },
      }),
    );
    expect(reasons.map((reason) => reason.code)).toEqual([
      'client.heavy-spammer',
      'client.bad-network',
    ]);
  });
});

describe('call types', () => {
  /** A ServiceRegistry over a fake `api_call_types`. */
  async function servicesWith(names: string[]): Promise<ServiceRegistry> {
    const rows = names.map((name, index) => ({
      id: index + 1,
      name,
      description: null,
      is_enabled: 1,
    }));
    const fakeDb = { select: () => ({ from: () => Promise.resolve(rows) }) } as unknown as Knex;
    const services = new ServiceRegistry(fakeDb);
    await services.load();
    return services;
  }

  it('lists every call type this build meters that the table lacks', async () => {
    const legacyOnly = await servicesWith(['ip-reputation', 'classify-message', 'scan-url']);
    expect(legacyOnly.missingCallTypes()).toEqual([
      'classify-comment',
      'classify-forum-post',
      'classify-registration',
    ]);
  });

  it('covers every kind handler', async () => {
    const services = await servicesWith(KIND_HANDLERS.map((handler) => handler.callType));
    const missing = services.missingCallTypes();
    for (const handler of KIND_HANDLERS) {
      expect(missing).not.toContain(handler.callType);
    }
  });
});
