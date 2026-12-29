/**
 * Configuration and start-up problems are reported to the operator as a plain list, every
 * problem at once, with no stack trace. Unknown failures stay as they were.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ConfigError,
  EXIT_CONFIG,
  formatProblems,
  operatorError,
  settingsError,
} from '../src/config/problems.js';
import { LookupLoadError } from '../src/lookups/index.js';
import { envFileProblems, loadConfig } from '../src/config.js';
import { TEST_VARIABLES } from './fakes/app-options.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A driver error shaped like mysql2's, with the SQL in `message` and without it in `sqlMessage`. */
function driverError(code: string, sqlMessage: string): Error {
  const error = new Error(`select \`address\` from \`blocked_emails\` - ${sqlMessage}`);
  Object.assign(error, { code, sqlMessage });
  return error;
}

describe('formatProblems', () => {
  it('lays out a heading, one bullet per problem and a footer', () => {
    expect(formatProblems('Heading:', ['first', 'second'], 'Footer.')).toBe(
      'Heading:\n\n  - first\n  - second\n\nFooter.',
    );
  });
});

describe('operatorError', () => {
  it('passes a ConfigError through unchanged', () => {
    const error = settingsError('/srv/.env', ['SS3_DB_NAME is not set.']);
    expect(operatorError(error)).toBe(error);
  });

  it('turns a missing table under a lookup into a migrate instruction, without the SQL', () => {
    const missing = driverError('ER_NO_SUCH_TABLE', "Table 'ss3.blocked_emails' doesn't exist");
    const result = operatorError(new LookupLoadError('blocked-emails', missing));

    expect(result).toBeInstanceOf(ConfigError);
    expect(result?.message).toContain(
      "Loading the blocked-emails lookup: Table 'ss3.blocked_emails' doesn't exist",
    );
    expect(result?.message).toContain('ss3 db migrate');
    expect(result?.message).not.toContain('select');
  });

  it('turns a refused connection into a check-your-settings message', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), {
      code: 'ECONNREFUSED',
    });
    expect(operatorError(refused)?.message).toContain('SS3_DB_HOST');
  });

  it('leaves anything else as a bug, with its stack trace', () => {
    expect(operatorError(new Error('boom'))).toBeNull();
    expect(operatorError(Object.assign(new Error('odd'), { code: 'ER_DUP_ENTRY' }))).toBeNull();
    expect(operatorError('not an error')).toBeNull();
  });
});

describe('loadConfig', () => {
  it('builds a config from the minimum settings, with no warnings', () => {
    const { config, warnings } = loadConfig(TEST_VARIABLES, projectRoot);
    expect(config.environment).toBe('production');
    expect(config.isDevelopment).toBe(false);
    expect(config.db.database).toBe('spamshield3_test');
    expect(warnings).toEqual([]);
  });

  it('lists every bad setting at once', () => {
    let caught: unknown = null;
    try {
      loadConfig(
        {
          ...TEST_VARIABLES,
          SS3_CLASSIFICATION_HASH_SALT: '',
          SS3_PROVISIONING_MAX_KEYS_PER_DAY: 'lots',
          SS3_TRUSTED_PROXIES: 'not-an-address',
          SS3_PORT: '70000',
          SS3_SITE_AUTO_REGISTER: 'maybe',
        },
        projectRoot,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    const message = (caught as Error).message;
    expect(message).toContain(
      'SS3_CLASSIFICATION_HASH_SALT is not set. It is required. Generate one with: openssl rand -hex 32',
    );
    expect(message).toContain('SS3_PROVISIONING_MAX_KEYS_PER_DAY must be a whole number');
    expect(message).toContain('SS3_TRUSTED_PROXIES has entries that are not addresses or CIDRs');
    expect(message).toContain('SS3_PORT must be a whole number from 1 to 65535');
    expect(message).toContain('SS3_SITE_AUTO_REGISTER must be true or false');
  });

  it('accepts an old name with a warning, and the new name wins when both are set', () => {
    const oldOnly = loadConfig({ ...TEST_VARIABLES, PORT: '4100' }, projectRoot);
    expect(oldOnly.config.server.port).toBe(4100);
    expect(oldOnly.warnings).toEqual([
      'PORT is now SS3_PORT. Rename it in .env; the old name will stop working.',
    ]);

    const both = loadConfig({ ...TEST_VARIABLES, PORT: '4100', SS3_PORT: '4200' }, projectRoot);
    expect(both.config.server.port).toBe(4200);
    expect(both.warnings).toEqual([]);
  });

  it('reads the Spam Shield 2 database from SS2_DB_*, never from the old DB_* names', () => {
    const current = loadConfig(
      { ...TEST_VARIABLES, SS2_DB_NAME: 'spamshield2', DB_USER: 'ss3-user' },
      projectRoot,
    );
    expect(current.config.ss2Db.database).toBe('spamshield2');
    expect(current.config.ss2Db.user).toBe('');
    expect(current.warnings).toEqual([]);
  });

  it('accepts the SS3_SS2_DB_* names of 3.11, with one warning each', () => {
    const { config, warnings } = loadConfig(
      { ...TEST_VARIABLES, SS3_SS2_DB_NAME: 'spamshield2' },
      projectRoot,
    );
    expect(config.ss2Db.database).toBe('spamshield2');
    expect(warnings).toEqual([
      'SS3_SS2_DB_NAME is now SS2_DB_NAME. Rename it in .env; the old name will stop working.',
    ]);
  });

  it('warns about an SS3_ name it does not read', () => {
    const { warnings } = loadConfig({ ...TEST_VARIABLES, SS3_PROT: '3000' }, projectRoot);
    expect(warnings).toEqual(['Unknown setting SS3_PROT is ignored. Check for a typo.']);
  });
});

describe('envFileProblems', () => {
  let directory = '';
  let envFilePath = '';

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ss3-env-'));
    envFilePath = join(directory, '.env');
    writeFileSync(envFilePath, '');
  });

  afterEach(() => {
    rmSync(directory, { recursive: true });
  });

  it.each([0o600, 0o400])('accepts a file only its owner can use (mode %i)', (mode) => {
    chmodSync(envFilePath, mode);
    expect(envFileProblems(envFilePath)).toEqual([]);
  });

  it.each([
    [0o664, '0664'],
    [0o640, '0640'],
    [0o604, '0604'],
    [0o620, '0620'],
  ])('refuses a file open to anyone else (mode %i), naming the fix', (mode, modeText) => {
    chmodSync(envFilePath, mode);
    expect(envFileProblems(envFilePath)).toEqual([
      `${envFilePath} is open to other users (mode ${modeText}). Run: chmod 600 '${envFilePath}'`,
    ]);
  });

  it('accepts a missing file, since the settings can come from the environment', () => {
    expect(envFileProblems(join(directory, 'absent'))).toEqual([]);
  });

  it('is reported with the bad settings, and stops the load even when they are all good', () => {
    const problem = 'the file is open';
    expect(() => loadConfig(TEST_VARIABLES, projectRoot, '.env', [problem])).toThrow(problem);
    expect(() =>
      loadConfig({ ...TEST_VARIABLES, SS3_PORT: '0' }, projectRoot, '.env', [problem]),
    ).toThrow(/the file is open[\s\S]*SS3_PORT must be/);
  });
});

describe('the CLI at start-up', () => {
  it('reports bad settings plainly and exits with EX_CONFIG, without a stack trace', () => {
    // The process environment wins over any local `.env`.
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'src/cli/index.ts', '--version'],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        env: {
          ...TEST_VARIABLES,
          SS3_CLASSIFICATION_HASH_SALT: '',
          SS3_PROVISIONING_MAX_KEYS_PER_DAY: 'lots',
        },
      },
    );

    expect(child.status).toBe(EXIT_CONFIG);
    expect(child.stderr).toContain("Spam Shield 3 can't start.");
    expect(child.stderr).toContain('SS3_CLASSIFICATION_HASH_SALT is not set.');
    expect(child.stderr).toContain('SS3_PROVISIONING_MAX_KEYS_PER_DAY must be a whole number');
    expect(child.stderr).not.toMatch(/^\s+at /m);
  }, 20000);
});
