/**
 * `POST /message`: the response contract, and form-encoded bodies, which the WordPress plugin sends.
 */

import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { RESULT_KEYS } from '../src/http/routes/message.js';
import type { LicenceRow, LicenceStore } from '../src/http/licence.js';
import type { CallMeter } from '../src/http/metering.js';
import type { MessageLogger, MessageLogEntry } from '../src/http/message-log.js';
import type { IpEventLogger } from '../src/reputation/events.js';
import { createClassifierRegistry } from '../src/scoring/message-checker.js';
import { emptyLookups } from './fixtures/empty-lookups.js';
import { createMemorySiteStore } from './fakes/site-store.js';

const VALID_KEY = 'A'.repeat(32);

function licenceRow(overrides: Partial<LicenceRow> = {}): LicenceRow {
  return {
    licence_id: 42,
    api_key_id: 7,
    language: 'en',
    is_active: 1,
    is_admin: 0,
    is_unmetered: 0,
    calls_made_today: 1,
    daily_call_quota: 10000,
    ...overrides,
  };
}

interface Harness {
  app: FastifyInstance;
  metered: string[];
  logged: MessageLogEntry[];
  events: Array<{ ip: string; event: string }>;
}

function buildHarness(
  options: {
    row?: LicenceRow | undefined;
    meterFails?: boolean;
    eventFails?: boolean;
    withMessageLogger?: boolean;
  } = {},
): Harness {
  const metered: string[] = [];
  const logged: MessageLogEntry[] = [];
  const events: Array<{ ip: string; event: string }> = [];

  const licenceStore: LicenceStore = {
    findByApiKey: () => Promise.resolve('row' in options ? options.row : licenceRow()),
  };

  const meter: CallMeter = {
    record: (_licence, callTypeName) => {
      metered.push(callTypeName);
      return options.meterFails ? Promise.reject(new Error('meter down')) : Promise.resolve();
    },
  };

  const messageLogger: MessageLogger = {
    save: (entry) => {
      logged.push(entry);
    },
  };

  const eventLogger: IpEventLogger = {
    logIpEvent: (ipAddress: string, eventName: string) => {
      events.push({ ip: ipAddress, event: eventName });
      return options.eventFails ? Promise.reject(new Error('ip_log down')) : Promise.resolve();
    },
  };

  const lookups = emptyLookups();

  const app = buildApp({
    ...testAppOptions(),
    licenceStore,
    siteStore: createMemorySiteStore(),
    scoring: {
      classifiers: createClassifierRegistry(lookups, {
        // A stand-in for the reputation classifier: these tests are about the
        // route, and the real one needs a database. Its own behaviour is
        // verified in tests/sender-ip-reputation.test.ts.
        senderIpReputation: { slug: 'sender-ip-reputation', scan: () => undefined },
      }),
      lookups,
      meter,
      eventLogger,
      ...(options.withMessageLogger === false ? {} : { messageLogger }),
    },
  });

  return { app, metered, logged, events };
}

/** POST a form-encoded body, exactly as the WordPress plugin does. */
async function postForm(
  app: FastifyInstance,
  payload: string,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: 'POST',
    url: '/message',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-apikey': VALID_KEY,
      ...headers,
    },
    payload,
  });
}

describe('POST /message — the envelope', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('accepts a form-encoded body, as the WordPress plugin sends', async () => {
    // ⚠ The single most valuable thing the plugin source revealed. Fastify parses
    // only JSON by default, so without the form parser every real request from
    // the deployed client would fail — and it would fail as a parse error, not
    // as anything that looks like a scoring problem.
    const response = await postForm(harness.app, 'message=hello%20there&ip=203.0.113.7');

    expect(response.statusCode).toBe(200);
    expect(response.json().result).toBeDefined();
  });

  it('accepts a JSON body too', async () => {
    const response = await harness.app.inject({
      method: 'POST',
      url: '/message',
      headers: { 'x-apikey': VALID_KEY },
      payload: { message: 'hello there', ip: '203.0.113.7' },
    });

    expect(response.statusCode).toBe(200);
  });

  it('parses nested form keys, which querystring would flatten', async () => {
    // ⚠ The plugin sends `countryRestriction[countryCodes][0]=RU`. Node's built-in
    // querystring parser produces a literal key of that name instead of a nested
    // object, and the classifier would then silently ignore the restriction —
    // a scoring change with no error anywhere.
    const response = await postForm(
      harness.app,
      'message=hi&countryRestriction[mode]=block-list&countryRestriction[countryCodes][0]=RU',
    );

    expect(response.statusCode).toBe(200);
  });

  it('carries timing on every response', async () => {
    // ⚠ The plugin discards any response without a top-level `timing` key,
    // whatever else it contains.
    const body = (await postForm(harness.app, 'message=hi')).json();

    expect(body.timing).toBeDefined();
    expect(typeof body.timing.start).toBe('string');
    expect(typeof body.timing.duration).toBe('number');
    expect(body.timing.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('never leaves timing.end at its initial 0', async () => {
    // A 0 here would mean a reply escaped without going through the responder.
    const body = (await postForm(harness.app, 'message=hi')).json();
    expect(body.timing.end).not.toBe(0);
  });

  it('returns exactly the result keys ss2 leaves behind', async () => {
    // Catches `source`, `fields`, `licence` or `scoringDefects` reaching a caller. `scriptRestriction` is
    // present only when the caller sent one.
    const body = (await postForm(harness.app, 'message=hi&scriptRestriction[nonLatin]=0.2')).json();

    expect(Object.keys(body.result)).toEqual([...RESULT_KEYS]);
  });

  it('omits scriptRestriction entirely when the caller sent none', async () => {
    // ⚠ Faithful to ss2, and by the same mechanism: it assigns
    // `req.body.scriptRestriction` unconditionally, so the property holds
    // `undefined`, and JSON serialisation drops it. The key is absent rather
    // than null.
    const body = (await postForm(harness.app, 'message=hi')).json();

    expect(body.result).not.toHaveProperty('scriptRestriction');
    expect(Object.keys(body.result)).toEqual(
      RESULT_KEYS.filter((key) => key !== 'scriptRestriction'),
    );
  });

  it('gives the plugin the three keys it requires', async () => {
    // `class-spam-report.php::set_api_response` silently stores the raw response
    // if any of these is missing, and `get_is_spam()` then reads a key that does
    // not exist.
    const { result } = (await postForm(harness.app, 'message=hi&ip=203.0.113.7')).json();

    expect(result.classification).toBeDefined();
    expect(result.classifiers).toBeDefined();
    expect(result.sender).toBeDefined();
  });

  it('sends notes as the envelope messages, not inside result', async () => {
    // ss2 captures `message.notes` before deleting the key, and passes them to
    // sendData as the `messages` argument.
    const body = (await postForm(harness.app, 'message=')).json();

    expect(body.result.notes).toBeUndefined();
    if (body.messages !== undefined) {
      expect(Array.isArray(body.messages)).toBe(true);
    }
  });

  it('echoes scriptRestriction back but swallows countryRestriction', async () => {
    // ⚠ ss2 deletes `countryRestriction` and never deletes `scriptRestriction`.
    // Almost certainly an oversight, but it is observable output.
    const { result } = (
      await postForm(
        harness.app,
        'message=hi&scriptRestriction[nonLatin]=0.2&countryRestriction[mode]=block-list',
      )
    ).json();

    expect(result.scriptRestriction).toEqual({ nonLatin: '0.2' });
    expect(result).not.toHaveProperty('countryRestriction');
  });
});

describe('POST /message — scoring behaviour', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = buildHarness();
    await harness.app.ready();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  it('scores an absent message as an empty one rather than failing', async () => {
    // ss2 defaults an absent message to '' and scores it.
    const response = await postForm(harness.app, 'ip=203.0.113.7');

    expect(response.statusCode).toBe(200);
    expect(response.json().result.classification).toBeDefined();
  });

  it('rejects a non-string message with a 400', async () => {
    // ⚠ The agreed fix for a long-standing ss2 trap: `message: null` reaches its
    // tokeniser and throws, turning a bad request into a 500. The route schema
    // is the right place to catch it — not a coercion buried in the pipeline.
    const response = await harness.app.inject({
      method: 'POST',
      url: '/message',
      headers: { 'x-apikey': VALID_KEY },
      payload: { message: null, ip: '203.0.113.7' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'Invalid message' });
  });

  it('returns all eleven classifiers in registration order', async () => {
    // Registration order is also the order scores are added in, so it is checked against the registry.
    const lookups = emptyLookups();
    const expectedOrder = createClassifierRegistry(lookups, {
      senderIpReputation: { slug: 'sender-ip-reputation', scan: () => undefined },
    }).registrations.map((registration) => registration.slug);

    const { result } = (await postForm(harness.app, 'message=hi')).json();

    expect(expectedOrder).toHaveLength(11);
    expect(Object.keys(result.classifiers)).toEqual(expectedOrder);
  });

  it('carries the sender IP through to the response', async () => {
    const { result } = (await postForm(harness.app, 'message=hi&ip=203.0.113.7')).json();

    expect(result.sender.ip).toBe('203.0.113.7');
  });
});

describe('POST /message — side effects', () => {
  it('records exactly one metered call', async () => {
    const harness = buildHarness();
    await harness.app.ready();

    await postForm(harness.app, 'message=hi');

    expect(harness.metered).toEqual(['classify-message']);
    await harness.app.close();
  });

  it('still answers when metering fails', async () => {
    // ⚠ Fire and forget. The caller has already been scored; a billing failure
    // must not cost them the answer.
    const harness = buildHarness({ meterFails: true });
    await harness.app.ready();

    const response = await postForm(harness.app, 'message=hi');

    expect(response.statusCode).toBe(200);
    await harness.app.close();
  });

  it('writes a message-log entry carrying the coerced fields', async () => {
    const harness = buildHarness();
    await harness.app.ready();

    await postForm(harness.app, 'message=hello&fields[name]=Bob&ip=203.0.113.7');

    expect(harness.logged).toHaveLength(1);
    expect(harness.logged[0]?.fields).toEqual({ name: 'Bob' });
    await harness.app.close();
  });

  it('writes no message log when none is configured', async () => {
    const harness = buildHarness({ withMessageLogger: false });
    await harness.app.ready();

    const response = await postForm(harness.app, 'message=hi');

    expect(response.statusCode).toBe(200);
    expect(harness.logged).toHaveLength(0);
    await harness.app.close();
  });

  it('logs no spam event for a message that is not spam', async () => {
    const harness = buildHarness();
    await harness.app.ready();

    await postForm(harness.app, 'message=a%20perfectly%20ordinary%20enquiry&ip=203.0.113.7');

    expect(harness.events).toHaveLength(0);
    await harness.app.close();
  });

  it('logs a spam event, and still answers if that write fails', async () => {
    // ⚠ ss2 has no catch here: a failed insert leaves the response unsent. The
    // hint forces a spam verdict without needing any rules loaded.
    const harness = buildHarness({ eventFails: true });
    await harness.app.ready();

    const response = await postForm(
      harness.app,
      'message=hi&ip=203.0.113.7&fields[spam-shield-hints]=force-to-spam',
    );

    expect(response.statusCode).toBe(200);
    expect(response.json().result.classification.isSpam).toBe(true);
    expect(harness.events).toEqual([{ ip: '203.0.113.7', event: 'spam' }]);
    await harness.app.close();
  });

  it('logs no spam event when the sender sent no IP', async () => {
    // ⚠ A caller that omits `ip` opts out of reputation entirely — nothing to
    // log against.
    const harness = buildHarness();
    await harness.app.ready();

    await postForm(harness.app, 'message=hi&fields[spam-shield-hints]=force-to-spam');

    expect(harness.events).toHaveLength(0);
    await harness.app.close();
  });
});

describe('POST /message — auth', () => {
  it('401s without an API key', async () => {
    const harness = buildHarness({ row: undefined });
    await harness.app.ready();

    const response = await harness.app.inject({
      method: 'POST',
      url: '/message',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'message=hi',
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: 'No API Key specified' });
    await harness.app.close();
  });

  it('401s when the daily quota is exhausted', async () => {
    const harness = buildHarness({
      row: licenceRow({ calls_made_today: 100, daily_call_quota: 100 }),
    });
    await harness.app.ready();

    const response = await postForm(harness.app, 'message=hi');

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: 'No more API pcalls available today.' });
    await harness.app.close();
  });

  it('scores nothing when auth fails', async () => {
    // The gate runs before the handler, so no metered call and no message log.
    const harness = buildHarness({ row: undefined });
    await harness.app.ready();

    await harness.app.inject({
      method: 'POST',
      url: '/message',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'message=hi',
    });

    expect(harness.metered).toHaveLength(0);
    expect(harness.logged).toHaveLength(0);
    await harness.app.close();
  });
});
