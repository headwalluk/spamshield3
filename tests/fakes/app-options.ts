/**
 * The settings, logger and database every test app is built with.
 */

import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadConfig, type Config } from '../../src/config.js';
import { createDatabase } from '../../src/db.js';
import { SILENT_LOGGER } from '../../src/logger.js';
import type { BuildAppOptions } from '../../src/app.js';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The minimum a test configuration needs; tests add or override settings on top. */
export const TEST_VARIABLES: Readonly<Record<string, string>> = {
  SS3_ENVIRONMENT: 'production',
  SS3_LOG_LEVEL: 'warn',
  SS3_DB_NAME: 'spamshield3_test',
  SS3_DB_USER: 'test',
  SS3_DB_PASSWORD: 'test',
  SS3_CLASSIFICATION_HASH_SALT: 'test-salt-0123456789abcdef0123456789abcdef',
};

/** Load a configuration from the test variables plus any overrides. */
export function testConfig(overrides: Readonly<Record<string, string>> = {}): Config {
  return loadConfig({ ...TEST_VARIABLES, ...overrides }, PROJECT_ROOT, 'test variables').config;
}

/** The required buildApp options. The database is lazy and never connects unless queried. */
export function testAppOptions(
  config: Config = testConfig(),
): Pick<BuildAppOptions, 'config' | 'logger' | 'database'> {
  return { config, logger: SILENT_LOGGER, database: createDatabase(config.db, SILENT_LOGGER) };
}
