/**
 * config.ts — reads `.env` and the environment into a typed `Config`. The only reader of either.
 *
 * Every setting is `SS3_` plus a name, except the Spam Shield 2 database's `SS2_DB_*`;
 * `.env.sample` documents them all. A setting's old name still works for now, with a warning
 * naming the new one.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { normaliseNetworkList } from './auth/networks.js';
import { settingsError } from './config/problems.js';

export type LogLevel = 'warn' | 'info' | 'debug';
export type Environment = 'development' | 'production';

/** The prefix on every setting but the Spam Shield 2 database's. */
export const SETTING_PREFIX = 'SS3_';

/** The shortest salt accepted for hashing personal data. */
export const MIN_HASH_SALT_LENGTH = 32;

/** The highest TCP port. */
const MAX_PORT = 65_535;

/** The permission bits of a file's mode, and those that give anyone but the owner access. */
const PERMISSION_BITS = 0o777;
const GROUP_AND_OTHER_BITS = 0o077;

/** Settings whose old name isn't the new one without its prefix. */
const OLD_NAME_EXCEPTIONS: Readonly<Record<string, string>> = {
  SS3_ENVIRONMENT: 'NODE_ENV',
};

/** Every setting this build reads; any other `SS3_` name is reported as a likely typo. */
export const KNOWN_SETTINGS = [
  'SS3_ENVIRONMENT',
  'SS3_LOG_LEVEL',
  'SS3_HOST',
  'SS3_PORT',
  'SS3_DB_HOST',
  'SS3_DB_PORT',
  'SS3_DB_NAME',
  'SS3_DB_USER',
  'SS3_DB_PASSWORD',
  'SS3_HEADWALL_API_URL',
  'SS3_HEADWALL_API_KEY',
  'SS3_EXCLUDE_AI_CRAWLERS_FROM_TRUSTED',
  'SS3_SERVER_NAME',
  'SS3_INSTANCE_NAME',
  'SS3_KEY_SIGNUP_URL',
  'SS3_DISABLED_KINDS',
  'SS3_SITE_AUTO_REGISTER',
  'SS3_TRUSTED_PROXIES',
  'SS3_CLIENT_IP_HEADER',
  'SS3_PROVISIONING_MAX_ACCOUNTS_PER_DAY',
  'SS3_PROVISIONING_MAX_CHANGES_PER_DAY',
  'SS3_PROVISIONING_MAX_KEYS_PER_DAY',
  'SS3_BACKUP_DIR',
  'SS3_BLOCKLIST_DIR',
  'SS3_RBL_SIDELOAD_FILE',
  'SS3_RETAIN_MESSAGES_DAYS',
  'SS3_RETAIN_SPAM_DAYS',
  'SS3_RETAIN_NETWORK_ABUSE_DAYS',
  'SS3_RETAIN_VULN_PROBE_DAYS',
  'SS3_RETAIN_FAILED_LOGIN_DAYS',
  'SS3_RETAIN_HARD_BLOCK_DAYS',
  'SS3_RETAIN_API_CALL_LOG_DAYS',
  'SS3_CLASSIFICATION_RAW_RETENTION_DAYS',
  'SS3_CLASSIFICATION_HASH_SALT',
  'SS2_DB_HOST',
  'SS2_DB_PORT',
  'SS2_DB_NAME',
  'SS2_DB_USER',
  'SS2_DB_PASSWORD',
] as const;

export type SettingName = (typeof KNOWN_SETTINGS)[number];

/** A setting's earlier name: without the prefix, or for `SS2_DB_*`, with it. */
export function oldNameOf(name: SettingName): string {
  const derivedName = name.startsWith(SETTING_PREFIX)
    ? name.slice(SETTING_PREFIX.length)
    : `${SETTING_PREFIX}${name}`;
  return OLD_NAME_EXCEPTIONS[name] ?? derivedName;
}

export interface DatabaseSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export interface Config {
  environment: Environment;
  isDevelopment: boolean;
  logLevel: LogLevel;
  /** This process's index within the PM2 cluster; 0 when not under PM2. */
  workerIndex: number;
  server: { host: string; port: number };
  db: DatabaseSettings;
  /** The operator's own trusted-network provider; registered only when both are set. */
  headwallApi: { url: string; key: string };
  /** Withdraws trusted status from the `ai-crawler` category. Off by default, as ss2. */
  trustedProviders: { excludeAiCrawlers: boolean };
  /** What `/v3/capabilities` says about this instance. */
  v3: {
    serverName: string;
    /** The instance's public name; empty omits it. */
    instanceName: string;
    /** Where a client sends someone to get a key; empty omits it. */
    keySignupUrl: string;
    /** Kinds listed as disabled, whose routes answer 503. */
    disabledKinds: string[];
  };
  /** Whether a request naming an unknown domain in `X-Caller` registers it as a site. */
  sites: { autoRegister: boolean };
  /** Where a request came from, behind proxies. */
  clientAddress: { trustedProxies: string[]; header: string };
  /** Daily caps on each provisioner. */
  provisioning: { maxAccountsPerDay: number; maxChangesPerDay: number; maxKeysPerDay: number };
  /** Where `ss3 db backup` writes, and `db list` / `db restore` look. */
  backupDir: string;
  /** The exported IP blocklist; the file name is fixed at `ip-block-list.txt`, as ss2's. */
  blocklist: { directory: string; sideloadFile: string };
  /** Retention windows in days for `ss3 db clean`. Defaults are ss2's. */
  retainDays: {
    messages: number;
    spam: number;
    networkAbuse: number;
    vulnProbes: number;
    failedLogins: number;
    hardBlocks: number;
    apiCallLog: number;
  };
  /** Stored v3 classifications. */
  classifications: { rawRetentionDays: number; hashSalt: string };
  /** The frozen spamshield2 clone, read only by `ss3 parity export`. */
  ss2Db: DatabaseSettings;
}

/** A loaded config, with anything the operator should hear about that didn't stop it. */
export interface LoadedConfig {
  config: Config;
  warnings: string[];
}

/** Collects problems and warnings while reading typed values out of a variable map. */
class SettingsReader {
  readonly problems: string[] = [];
  readonly warnings: string[] = [];
  private readonly variables: Readonly<Record<string, string | undefined>>;

  constructor(variables: Readonly<Record<string, string | undefined>>) {
    this.variables = variables;
  }

  /** The trimmed value, from the new name or else the old one; undefined when unset or empty. */
  raw(name: SettingName): string | undefined {
    let value = this.variables[name];
    const oldName = oldNameOf(name);
    const oldValue = this.variables[oldName];
    if (value === undefined && oldValue !== undefined) {
      this.warnings.push(
        `${oldName} is now ${name}. Rename it in .env; the old name will stop working.`,
      );
      value = oldValue;
    }
    const trimmed = value?.trim();
    return trimmed === undefined || trimmed === '' ? undefined : trimmed;
  }

  /** The value, or a problem when unset. Secrets come through here and never have a default. */
  required(name: SettingName, hint = ''): string {
    const value = this.raw(name);
    if (value === undefined) {
      this.problems.push(`${name} is not set. It is required.${hint === '' ? '' : ` ${hint}`}`);
    }
    return value ?? '';
  }

  optional(name: SettingName, fallback: string): string {
    return this.raw(name) ?? fallback;
  }

  choice<Choice extends string>(
    name: SettingName,
    choices: readonly Choice[],
    fallback: Choice,
  ): Choice {
    const value = this.raw(name) ?? fallback;
    const matched = choices.find((candidate) => candidate === value);
    if (matched === undefined) {
      this.problems.push(`${name} must be one of ${choices.join(', ')}; got "${value}".`);
    }
    return matched ?? fallback;
  }

  integer(name: SettingName, fallback: number, minimum: number, maximum: number): number {
    const value = this.raw(name);
    const parsed = value === undefined ? fallback : Number(value);
    const isValid = Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum;
    if (!isValid) {
      this.problems.push(
        `${name} must be a whole number from ${minimum} to ${maximum}; got "${value}".`,
      );
    }
    return isValid ? parsed : fallback;
  }

  /** A whole number of 1 or more, such as a count of days. */
  positiveInteger(name: SettingName, fallback: number): number {
    return this.integer(name, fallback, 1, Number.MAX_SAFE_INTEGER);
  }

  /** A switch. ss2's spellings are accepted, so a line copied from ss2's `.env` means the same. */
  flag(name: SettingName, fallback: boolean): boolean {
    const value = this.raw(name)?.toLowerCase();
    let result = fallback;
    if (value === 'true' || value === '1' || value === 'yes' || value === 'on') {
      result = true;
    } else if (value === 'false' || value === '0' || value === 'no' || value === 'off') {
      result = false;
    } else if (value !== undefined) {
      this.problems.push(`${name} must be true or false; got "${value}".`);
    }
    return result;
  }

  /** A comma-separated list; blanks are dropped. */
  list(name: SettingName): string[] {
    const value = this.raw(name) ?? '';
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');
  }

  /** An absolute URL, or empty when unset. */
  optionalUrl(name: SettingName): string {
    const value = this.raw(name) ?? '';
    if (value !== '' && !URL.canParse(value)) {
      this.problems.push(`${name} must be an absolute URL; got "${value}".`);
    }
    return value;
  }

  /** Addresses or CIDRs, with every malformed entry reported at once. */
  networkList(name: SettingName): string[] {
    const { networks, invalid } = normaliseNetworkList(this.list(name));
    if (invalid.length > 0) {
      this.problems.push(
        `${name} has entries that are not addresses or CIDRs: ${invalid.join(', ')}.`,
      );
    }
    return networks;
  }

  /** The instance's hash salt: required, and long enough to resist guessing. */
  hashSalt(name: SettingName): string {
    const generate = 'Generate one with: openssl rand -hex 32';
    const salt = this.required(name, generate);
    if (salt !== '' && salt.length < MIN_HASH_SALT_LENGTH) {
      this.problems.push(
        `${name} is ${salt.length} characters; it needs at least ${MIN_HASH_SALT_LENGTH}. ${generate}`,
      );
    }
    return salt;
  }

  /** Report `SS3_` names this build doesn't read, under either a current or an old name. */
  reportUnknownSettings(): void {
    const known = new Set<string>([...KNOWN_SETTINGS, ...KNOWN_SETTINGS.map(oldNameOf)]);
    for (const name of Object.keys(this.variables)) {
      if (name.startsWith(SETTING_PREFIX) && !known.has(name)) {
        this.warnings.push(`Unknown setting ${name} is ignored. Check for a typo.`);
      }
    }
  }
}

/** Normalise PM2's `NODE_APP_INSTANCE`: anything but a clean non-negative integer is 0. */
export function parseWorkerIndex(value: string | undefined): number {
  const raw = String(value ?? '').trim();
  return /^\d+$/.test(raw) ? parseInt(raw, 10) : 0;
}

/** Validate and normalise settings into a Config. Throws a ConfigError listing every problem, `sourceProblems` first. */
export function loadConfig(
  variables: Readonly<Record<string, string | undefined>>,
  projectRoot: string,
  sourceName = '.env',
  sourceProblems: readonly string[] = [],
): LoadedConfig {
  const reader = new SettingsReader(variables);
  reader.problems.push(...sourceProblems);
  reader.reportUnknownSettings();
  const environment = reader.choice(
    'SS3_ENVIRONMENT',
    ['development', 'production'] as const,
    'production',
  );

  const config: Config = {
    environment,
    isDevelopment: environment === 'development',
    logLevel: reader.choice('SS3_LOG_LEVEL', ['warn', 'info', 'debug'] as const, 'info'),
    workerIndex: parseWorkerIndex(variables['NODE_APP_INSTANCE']),
    server: {
      host: reader.optional('SS3_HOST', '0.0.0.0'),
      port: reader.integer('SS3_PORT', 5041, 1, MAX_PORT),
    },
    db: {
      host: reader.optional('SS3_DB_HOST', '127.0.0.1'),
      port: reader.integer('SS3_DB_PORT', 3306, 1, MAX_PORT),
      database: reader.required('SS3_DB_NAME'),
      user: reader.required('SS3_DB_USER'),
      password: reader.required('SS3_DB_PASSWORD'),
    },
    headwallApi: {
      url: reader.optionalUrl('SS3_HEADWALL_API_URL'),
      key: reader.optional('SS3_HEADWALL_API_KEY', ''),
    },
    trustedProviders: {
      excludeAiCrawlers: reader.flag('SS3_EXCLUDE_AI_CRAWLERS_FROM_TRUSTED', false),
    },
    v3: {
      serverName: reader.optional('SS3_SERVER_NAME', 'SpamShield'),
      instanceName: reader.optional('SS3_INSTANCE_NAME', ''),
      keySignupUrl: reader.optionalUrl('SS3_KEY_SIGNUP_URL'),
      disabledKinds: reader.list('SS3_DISABLED_KINDS'),
    },
    sites: { autoRegister: reader.flag('SS3_SITE_AUTO_REGISTER', false) },
    clientAddress: {
      trustedProxies: reader.networkList('SS3_TRUSTED_PROXIES'),
      header: reader.optional('SS3_CLIENT_IP_HEADER', 'x-forwarded-for').toLowerCase(),
    },
    provisioning: {
      maxAccountsPerDay: reader.positiveInteger('SS3_PROVISIONING_MAX_ACCOUNTS_PER_DAY', 20),
      maxChangesPerDay: reader.positiveInteger('SS3_PROVISIONING_MAX_CHANGES_PER_DAY', 100),
      maxKeysPerDay: reader.positiveInteger('SS3_PROVISIONING_MAX_KEYS_PER_DAY', 200),
    },
    backupDir: resolve(projectRoot, reader.optional('SS3_BACKUP_DIR', 'var/backups')),
    blocklist: {
      directory: resolve(projectRoot, reader.optional('SS3_BLOCKLIST_DIR', 'var/blocklist')),
      sideloadFile: reader.optional('SS3_RBL_SIDELOAD_FILE', ''),
    },
    retainDays: {
      messages: reader.positiveInteger('SS3_RETAIN_MESSAGES_DAYS', 4),
      spam: reader.positiveInteger('SS3_RETAIN_SPAM_DAYS', 46),
      networkAbuse: reader.positiveInteger('SS3_RETAIN_NETWORK_ABUSE_DAYS', 91),
      vulnProbes: reader.positiveInteger('SS3_RETAIN_VULN_PROBE_DAYS', 91),
      failedLogins: reader.positiveInteger('SS3_RETAIN_FAILED_LOGIN_DAYS', 46),
      hardBlocks: reader.positiveInteger('SS3_RETAIN_HARD_BLOCK_DAYS', 101),
      apiCallLog: reader.positiveInteger('SS3_RETAIN_API_CALL_LOG_DAYS', 90),
    },
    classifications: {
      rawRetentionDays: reader.positiveInteger('SS3_CLASSIFICATION_RAW_RETENTION_DAYS', 30),
      hashSalt: reader.hashSalt('SS3_CLASSIFICATION_HASH_SALT'),
    },
    ss2Db: {
      host: reader.optional('SS2_DB_HOST', '127.0.0.1'),
      port: reader.integer('SS2_DB_PORT', 3306, 1, MAX_PORT),
      database: reader.optional('SS2_DB_NAME', ''),
      user: reader.optional('SS2_DB_USER', ''),
      password: reader.optional('SS2_DB_PASSWORD', ''),
    },
  };

  if (reader.problems.length > 0) {
    throw settingsError(sourceName, reader.problems);
  }
  return { config, warnings: reader.warnings };
}

/** The project root: the directory above `src/` or `dist/`. */
export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A problem if anyone but its owner has access to the `.env` file. Windows has no such modes. */
export function envFileProblems(envFilePath: string): string[] {
  if (process.platform === 'win32' || !existsSync(envFilePath)) {
    return [];
  }
  const mode = statSync(envFilePath).mode & PERMISSION_BITS;
  const isPrivate = (mode & GROUP_AND_OTHER_BITS) === 0;
  const modeText = mode.toString(8).padStart(4, '0');
  return isPrivate
    ? []
    : [`${envFilePath} is open to other users (mode ${modeText}). Run: chmod 600 '${envFilePath}'`];
}

/** Read a `.env` file into a plain map; empty when the file doesn't exist. */
export function readEnvFile(envFilePath: string): Record<string, string> {
  const fileVariables = existsSync(envFilePath) ? parseEnv(readFileSync(envFilePath, 'utf8')) : {};
  const variables: Record<string, string> = {};
  for (const [name, value] of Object.entries(fileVariables)) {
    if (value !== undefined) {
      variables[name] = value;
    }
  }
  return variables;
}

/** Load the project's `.env` and the process environment, which wins. The only process.env read. */
export function loadConfigFromEnvironment(): LoadedConfig {
  const envFilePath = resolve(PROJECT_ROOT, '.env');
  return loadConfig(
    { ...readEnvFile(envFilePath), ...process.env },
    PROJECT_ROOT,
    envFilePath,
    envFileProblems(envFilePath),
  );
}
