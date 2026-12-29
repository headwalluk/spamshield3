/**
 * `.env.sample` and the settings reader agree: the same names, and the sample's values are the defaults.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { KNOWN_SETTINGS, loadConfig } from '../src/config.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sample = parseEnv(readFileSync(resolve(projectRoot, '.env.sample'), 'utf8'));

/** Values for the settings the sample leaves empty because they have no default. */
const REQUIRED_VALUES = {
  SS3_DB_NAME: 'spamshield3',
  SS3_DB_USER: 'spamshield3',
  SS3_DB_PASSWORD: 'secret',
  SS3_CLASSIFICATION_HASH_SALT: 'sample-salt-0123456789abcdef0123456789abcdef',
};

describe('.env.sample', () => {
  it('lists every setting the reader knows, and nothing else', () => {
    expect(Object.keys(sample).sort()).toEqual([...KNOWN_SETTINGS].sort());
  });

  it('gives each setting its built-in default', () => {
    const fromSample = loadConfig({ ...sample, ...REQUIRED_VALUES }, projectRoot);
    const fromDefaults = loadConfig(REQUIRED_VALUES, projectRoot);
    expect(fromSample.warnings).toEqual([]);
    expect(fromSample.config).toEqual(fromDefaults.config);
  });
});
