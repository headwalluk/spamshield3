/**
 * tools/parity/diff-v3-contact-message.ts — compares `/v3` with `POST /message` for every payload.
 *
 * Usage: `npx tsx tools/parity/diff-v3-contact-message.ts [payload-dir ...]`. Writes nothing to the
 * database and opens no port. See `docs/parity.md` (*Checking a change*).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import qs from 'qs';
import { buildApp } from '../../src/app.js';
import { hashApiKey } from '../../src/auth/api-keys.js';
import { parseAddress } from '../../src/auth/networks.js';
import { loadConfigFromEnvironment } from '../../src/config.js';
import { createDatabase } from '../../src/db.js';
import { createLogger } from '../../src/logger.js';
import { SILENT_LOGGER } from '../../src/logger.js';
import type { LicenceRow } from '../../src/http/licence.js';
import { createLookupRegistry } from '../../src/lookups/index.js';
import { createConfiguredTrustedProviders } from '../../src/reputation/configured-providers.js';
import { createReputationEngine } from '../../src/reputation/engine.js';
import { createGeoIpLookup } from '../../src/reputation/geoip.js';
import { HINTS_FIELD_NAME } from '../../src/scoring/classifiers/hints-processor.js';
import { createClassifierRegistry } from '../../src/scoring/message-checker.js';
import { categoryFor } from '../../src/v3/classify/reasons.js';

const DEFAULT_DIRECTORIES = ['var/raw-messages-live', 'var/raw-messages'];
const LEGACY_KEY = 'D'.repeat(32);
const V3_KEY = `ss_${'D'.repeat(40)}`;
const CALLER = 'example.com';
const SCRIPT_SLUGS = ['latin', 'cyrillic', 'bengali', 'nonLatin'];
const MISSES_SHOWN = 8;

const LICENCE_ROW: LicenceRow = {
  licence_id: 1,
  api_key_id: 1,
  language: 'en',
  is_active: 1,
  is_admin: 0,
  is_unmetered: 1,
  calls_made_today: 0,
  daily_call_quota: 1_000_000,
};

const quietLogger = {
  info: (): void => undefined,
  warn: (message: string): void => console.warn(message),
  error: (message: string): void => console.error(message),
};

type Payload = Record<string, unknown>;

/** Every payload file, in a fixed order. */
function loadPayloads(directories: string[]): Array<{ file: string; payload: Payload }> {
  const payloads: Array<{ file: string; payload: Payload }> = [];
  for (const directory of directories) {
    for (const name of readdirSync(directory)
      .filter((entry) => entry.endsWith('.json'))
      .sort()) {
      const file = join(directory, name);
      payloads.push({ file, payload: JSON.parse(readFileSync(file, 'utf8')) as Payload });
    }
  }
  return payloads;
}

/** Whether a value is a plain object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Whether every field value is something v3's schema accepts: a scalar, or one level of array or object. */
function hasAcceptedFields(fields: Record<string, unknown>): boolean {
  const isScalar = (value: unknown): boolean => value === null || typeof value !== 'object';
  return Object.values(fields).every(
    (value) =>
      isScalar(value) ||
      (Array.isArray(value) && value.every(isScalar)) ||
      (isObject(value) && Object.values(value).every(isScalar)),
  );
}

/**
 * The v3 request for what legacy received, or a reason it can't be represented.
 *
 * `received` is the payload after the form-encoding round trip, so both sides see the same values.
 * With `foldAuthor`, the first name-like and email-like fields move into `author`.
 */
function toV3Request(
  received: Payload,
  foldAuthor: boolean,
): { request: Payload; hasHints: boolean } | { skip: string } {
  const message = received['message'] ?? '';
  const fields = isObject(received['fields']) ? { ...received['fields'] } : {};
  const ip = received['ip'];
  let result: { request: Payload; hasHints: boolean } | { skip: string };

  if (typeof message !== 'string') {
    result = { skip: 'message is not a string (legacy answers 400)' };
  } else if (!hasAcceptedFields(fields)) {
    result = { skip: 'a field nests deeper than one level (v3 refuses it)' };
  } else if (ip !== undefined && ip !== '' && (typeof ip !== 'string' || !parseAddress(ip))) {
    result = { skip: 'ip is not an address (v3 refuses it)' };
  } else {
    const request: Payload = { content: { body: message } };
    let hasHints = false;

    // Legacy scores each copy of the hint; v3's boolean scores once, so only repeats differ.
    const hints = fields[HINTS_FIELD_NAME];
    if (hints !== undefined) {
      delete fields[HINTS_FIELD_NAME];
      const forceCount =
        typeof hints === 'string'
          ? hints.split(',').filter((hint) => hint === 'force-to-spam').length
          : 0;
      hasHints = forceCount > 1;
      if (forceCount > 0) {
        request['signals'] = { forceSpam: true };
      }
    }

    if (foldAuthor) {
      const author: Record<string, unknown> = {};
      const nameField = Object.keys(fields).find((name) => /name/i.test(name));
      const emailField = Object.keys(fields).find((name) => /e-?mail/i.test(name));
      if (nameField !== undefined && typeof fields[nameField] === 'string') {
        author['name'] = fields[nameField];
        delete fields[nameField];
      }
      if (emailField !== undefined && typeof fields[emailField] === 'string') {
        author['email'] = fields[emailField];
        delete fields[emailField];
      }
      if (Object.keys(author).length > 0) {
        request['author'] = author;
      }
    }

    request['fields'] = fields;
    if (typeof ip === 'string' && ip !== '') {
      request['client'] = { ip };
    }

    const policy: Record<string, unknown> = {};
    const country = received['countryRestriction'];
    if (isObject(country) && Array.isArray(country['countryCodes'])) {
      policy['countryRestriction'] = {
        mode: country['mode'],
        countryCodes: country['countryCodes'],
      };
    }
    const script = received['scriptRestriction'];
    if (isObject(script)) {
      policy['scriptRestriction'] = Object.fromEntries(
        SCRIPT_SLUGS.filter((slug) => script[slug] !== undefined).map((slug) => [
          slug,
          Number(script[slug]),
        ]),
      );
    }
    if (Object.keys(policy).length > 0) {
      request['policy'] = policy;
    }

    result = { request, hasHints };
  }

  return result;
}

/** Legacy's per-classifier scores, summed by v3 reason code. */
function legacyTotalsByCode(classifiers: Record<string, { score: number }>): Map<string, number> {
  const totals = new Map<string, number>();
  for (const [slug, result] of Object.entries(classifiers)) {
    if (result.score !== 0) {
      const code = categoryFor(slug).code;
      totals.set(code, (totals.get(code) ?? 0) + result.score);
    }
  }
  return totals;
}

/** Whether two code → score maps agree to 3 dp. */
function totalsMatch(left: Map<string, number>, right: Map<string, number>): boolean {
  const codes = new Set([...left.keys(), ...right.keys()]);
  return [...codes].every(
    (code) => Math.abs((left.get(code) ?? 0) - (right.get(code) ?? 0)) < 0.0005,
  );
}

interface Tally {
  compared: number;
  matched: number;
  misses: string[];
}

/** Count one comparison, keeping the first few misses. */
function tally(target: Tally, isMatch: boolean, describe: () => string): void {
  target.compared += 1;
  if (isMatch) {
    target.matched += 1;
  } else if (target.misses.length < MISSES_SHOWN) {
    target.misses.push(describe());
  }
}

/** Print a tally; true when everything matched. */
function report(label: string, target: Tally): boolean {
  const isClean = target.matched === target.compared;
  console.log(
    `  ${isClean ? 'ok  ' : 'FAIL'} ${label.padEnd(44)} ${target.matched}/${target.compared}`,
  );
  for (const miss of target.misses) {
    console.log(`       ${miss}`);
  }
  return isClean;
}

async function main(): Promise<void> {
  const { config } = loadConfigFromEnvironment();
  const db = createDatabase(
    config.db,
    createLogger({ level: config.logLevel, tag: 'parity', stderrOnly: true }),
  );
  const directories =
    process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_DIRECTORIES;
  const payloads = loadPayloads(directories);

  const registry = createLookupRegistry(db, { logger: quietLogger });
  await registry.loadAll();
  const { lookups } = registry;
  const trustedProviders = createConfiguredTrustedProviders(config, quietLogger);
  await trustedProviders.load();
  const reputation = createReputationEngine({
    db,
    geoip: createGeoIpLookup({ countries: lookups.countries, logger: quietLogger }),
    trustedProviders,
    badNetworks: lookups.badNetworks,
    datacenterAsns: lookups.datacenterAsns,
    logger: quietLogger,
  });
  const classifiers = createClassifierRegistry(lookups, { reputation });
  if (classifiers.pendingClassifiers.length > 0) {
    throw new Error(`Placeholder classifiers: ${classifiers.pendingClassifiers.join(', ')}`);
  }

  const app = buildApp({
    config,
    logger: SILENT_LOGGER,
    database: db,
    registry,
    licenceStore: { findByApiKey: () => Promise.resolve(LICENCE_ROW) },
    v3KeyStore: {
      findByKeyHash: (keyHash) =>
        Promise.resolve(
          keyHash.equals(hashApiKey(V3_KEY))
            ? { row: LICENCE_ROW, scopes: ['classify'], hint: null, licenceTitle: null }
            : undefined,
        ),
    },
    siteStore: null,
    classificationStore: { save: () => Promise.resolve() },
    scoring: {
      classifiers,
      lookups,
      meter: { record: () => Promise.resolve() },
      eventLogger: { logIpEvent: () => Promise.resolve() },
    },
  });
  await app.ready();

  const skipped = new Map<string, number>();
  const tallies = {
    plainScore: { compared: 0, matched: 0, misses: [] } as Tally,
    plainVerdict: { compared: 0, matched: 0, misses: [] } as Tally,
    plainReasons: { compared: 0, matched: 0, misses: [] } as Tally,
    foldedScore: { compared: 0, matched: 0, misses: [] } as Tally,
    foldedVerdict: { compared: 0, matched: 0, misses: [] } as Tally,
    commentScore: { compared: 0, matched: 0, misses: [] } as Tally,
    forumPostScore: { compared: 0, matched: 0, misses: [] } as Tally,
    hintVerdict: { compared: 0, matched: 0, misses: [] } as Tally,
    status: { compared: 0, matched: 0, misses: [] } as Tally,
  };

  console.log(`\n  v3 contact-message differential over ${payloads.length} payloads\n`);

  for (const { file, payload } of payloads) {
    const encoded = qs.stringify(payload);
    const received = qs.parse(encoded, { plainObjects: true, depth: 32 }) as Payload;

    const legacy = await app.inject({
      method: 'POST',
      url: '/message',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-apikey': LEGACY_KEY,
        'x-caller': CALLER,
      },
      payload: encoded,
    });
    if (legacy.statusCode !== 200) {
      skipped.set(
        `legacy answered ${legacy.statusCode}`,
        (skipped.get(`legacy answered ${legacy.statusCode}`) ?? 0) + 1,
      );
      continue;
    }
    const legacyResult = legacy.json().result as {
      classification: { score: number; description: string };
      classifiers: Record<string, { score: number }>;
    };
    const legacyVerdict = legacyResult.classification.description.toLowerCase();

    for (const foldAuthor of [false, true]) {
      const mapped = toV3Request(received, foldAuthor);
      if ('skip' in mapped) {
        if (!foldAuthor) {
          skipped.set(mapped.skip, (skipped.get(mapped.skip) ?? 0) + 1);
        }
        continue;
      }

      const v3 = await app.inject({
        method: 'POST',
        url: '/v3/classify/contact-message',
        headers: { authorization: `Bearer ${V3_KEY}`, 'x-caller': CALLER },
        payload: mapped.request,
      });
      tally(
        tallies.status,
        v3.statusCode === 200,
        () => `${file}: v3 answered ${v3.statusCode} ${v3.body.slice(0, 200)}`,
      );
      if (v3.statusCode !== 200) {
        continue;
      }

      const classification = v3.json().classification as {
        score: number;
        verdict: string;
        reasons: Array<{ code: string; score: number }>;
      };
      const describe = (): string =>
        `${file}: legacy ${legacyResult.classification.score} ${legacyVerdict}, v3 ${classification.score} ${classification.verdict}`;

      if (mapped.hasHints) {
        // A repeated force-to-spam hint scores 100 per copy on legacy and once on v3.
        tally(tallies.hintVerdict, classification.verdict === legacyVerdict, describe);
      } else if (foldAuthor) {
        tally(
          tallies.foldedScore,
          classification.score === legacyResult.classification.score,
          describe,
        );
        tally(tallies.foldedVerdict, classification.verdict === legacyVerdict, describe);

        for (const [kind, target] of [
          ['comment', tallies.commentScore],
          ['forum-post', tallies.forumPostScore],
        ] as const) {
          const content = await app.inject({
            method: 'POST',
            url: `/v3/classify/${kind}`,
            headers: { authorization: `Bearer ${V3_KEY}`, 'x-caller': CALLER },
            payload: mapped.request,
          });
          const contentScore =
            content.statusCode === 200
              ? (content.json().classification as { score: number }).score
              : null;
          tally(
            target,
            contentScore === legacyResult.classification.score,
            () =>
              `${file}: legacy ${legacyResult.classification.score}, ${kind} ${contentScore ?? content.statusCode}`,
          );
        }
      } else {
        tally(
          tallies.plainScore,
          classification.score === legacyResult.classification.score,
          describe,
        );
        tally(tallies.plainVerdict, classification.verdict === legacyVerdict, describe);
        const v3Totals = new Map<string, number>();
        for (const reason of classification.reasons) {
          v3Totals.set(reason.code, (v3Totals.get(reason.code) ?? 0) + reason.score);
        }
        tally(
          tallies.plainReasons,
          totalsMatch(legacyTotalsByCode(legacyResult.classifiers), v3Totals),
          describe,
        );
      }
    }
  }

  const results = [
    report('v3 answered 200', tallies.status),
    report('score, fields passed through', tallies.plainScore),
    report('verdict, fields passed through', tallies.plainVerdict),
    report('reason totals by code, fields passed through', tallies.plainReasons),
    report('score, name and email folded into author', tallies.foldedScore),
    report('verdict, name and email folded into author', tallies.foldedVerdict),
    report('score, comment as plain text, author folded', tallies.commentScore),
    report('score, forum-post as plain text, author folded', tallies.forumPostScore),
    report('verdict, rows repeating the force-to-spam hint', tallies.hintVerdict),
  ];
  console.log('\n  Not compared:');
  for (const [reason, count] of skipped) {
    console.log(`    ${String(count).padStart(5)}  ${reason}`);
  }
  console.log('');

  await app.close();
  await db.destroy();
  process.exitCode = results.every(Boolean) ? 0 : 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
