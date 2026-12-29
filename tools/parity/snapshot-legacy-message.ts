/**
 * tools/parity/snapshot-legacy-message.ts — saves the `POST /message` result for every payload.
 *
 * Usage: `npx tsx tools/parity/snapshot-legacy-message.ts <output.jsonl> [payload-dir ...]`. Writes
 * nothing to the database. See `docs/parity.md` (*Checking a change*).
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import qs from 'qs';
import { buildApp } from '../../src/app.js';
import { loadConfigFromEnvironment } from '../../src/config.js';
import { createDatabase } from '../../src/db.js';
import { createLogger } from '../../src/logger.js';
import { SILENT_LOGGER } from '../../src/logger.js';
import type { LicenceRow } from '../../src/http/licence.js';
import { createLookupRegistry } from '../../src/lookups/index.js';
import { createConfiguredTrustedProviders } from '../../src/reputation/configured-providers.js';
import { createReputationEngine } from '../../src/reputation/engine.js';
import { createGeoIpLookup } from '../../src/reputation/geoip.js';
import { createClassifierRegistry } from '../../src/scoring/message-checker.js';

const DEFAULT_DIRECTORIES = ['var/raw-messages-live', 'var/raw-messages'];
const LEGACY_KEY = 'D'.repeat(32);
const CALLER = 'example.com';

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

/** Every payload file, in a fixed order. */
function loadPayloads(directories: string[]): Array<{ file: string; encoded: string }> {
  const payloads: Array<{ file: string; encoded: string }> = [];
  for (const directory of directories) {
    for (const name of readdirSync(directory)
      .filter((entry) => entry.endsWith('.json'))
      .sort()) {
      const file = join(directory, name);
      payloads.push({ file, encoded: qs.stringify(JSON.parse(readFileSync(file, 'utf8'))) });
    }
  }
  return payloads;
}

async function main(): Promise<void> {
  const { config } = loadConfigFromEnvironment();
  const db = createDatabase(
    config.db,
    createLogger({ level: config.logLevel, tag: 'parity', stderrOnly: true }),
  );
  const [outputPath, ...directoryArguments] = process.argv.slice(2);
  if (outputPath === undefined) {
    throw new Error('Usage: snapshot-legacy-message.ts <output.jsonl> [payload-dir ...]');
  }
  const directories = directoryArguments.length > 0 ? directoryArguments : DEFAULT_DIRECTORIES;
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

  const app = buildApp({
    config,
    logger: SILENT_LOGGER,
    database: db,
    registry,
    licenceStore: { findByApiKey: () => Promise.resolve(LICENCE_ROW) },
    siteStore: null,
    scoring: {
      classifiers,
      lookups,
      meter: { record: () => Promise.resolve() },
      eventLogger: { logIpEvent: () => Promise.resolve() },
    },
  });
  await app.ready();

  const lines: string[] = [];
  for (const { file, encoded } of payloads) {
    const response = await app.inject({
      method: 'POST',
      url: '/message',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-apikey': LEGACY_KEY,
        'x-caller': CALLER,
      },
      payload: encoded,
    });
    const body = response.json() as { result?: unknown };
    lines.push(JSON.stringify({ file, status: response.statusCode, result: body.result ?? null }));
  }
  writeFileSync(outputPath, `${lines.join('\n')}\n`);
  console.log(`Wrote ${lines.length} results to ${outputPath}`);

  await app.close();
  await db.destroy();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
