/**
 * ss3 licence / api-key — the accounts and keys the API authenticates with.
 *
 * See `docs/accounts-sites-and-keys.md` (*API keys*).
 */

import type { Command } from 'commander';
import type { Knex } from 'knex';
import {
  DEFAULT_KEY_SCOPES,
  PROVISION_SCOPE,
  apiKeyHint,
  generateLegacyApiKey,
  generatePrefixedApiKey,
  hashApiKey,
} from '../../auth/api-keys.js';
import { MAX_NETWORKS_PER_KEY } from '../../auth/networks.js';
import { siteDomainFrom } from '../../sites/domains.js';
import { networksOption } from './provisioning.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

export { DEFAULT_KEY_SCOPES } from '../../auth/api-keys.js';

interface LicenceRow {
  id: number;
  title: string | null;
  daily_call_quota: number;
  is_active: number;
  is_admin: number;
  is_unmetered: number;
  can_create_api_keys: number;
  can_create_always_allow_ips: number;
}

interface ApiKeyRow {
  id: number;
  licence_id: number;
  key_hint: string | null;
  is_active: number;
  notes: string | null;
  pinned_domain: string | null;
}

const tick = (value: number): string => (value ? 'yes' : 'no');

interface LicenceCreateOptions {
  title?: string;
  quota?: string;
  admin?: boolean;
  unmetered?: boolean;
  inactive?: boolean;
}

async function runLicenceCreate(context: CliContext, options: LicenceCreateOptions): Promise<void> {
  const { db } = context;
  const quota = options.quota === undefined ? undefined : Number.parseInt(options.quota, 10);
  if (quota !== undefined && (Number.isNaN(quota) || quota < 0)) {
    throw new Error(`--quota must be a non-negative whole number, got "${options.quota}"`);
  }

  const row: Record<string, unknown> = {
    // ⚠ The schema default for daily_call_quota is 1, which is almost certainly
    // not what anyone wants — an unspecified quota would allow a single call per
    // day. Default to something usable and say so, rather than inheriting it.
    daily_call_quota: quota ?? 10_000,
    is_active: options.inactive ? 0 : 1,
    is_admin: options.admin ? 1 : 0,
    is_unmetered: options.unmetered ? 1 : 0,
    // A licence that cannot create its own keys is the common case; the admin
    // CLI creates them instead.
    can_create_api_keys: 0,
    can_create_always_allow_ips: 1,
    can_create_always_allow_ip_groups: 1,
  };
  if (options.title) {
    row['title'] = options.title;
  }

  const [insertedId] = await db('licences').insert(row);
  const licenceId = Number(insertedId);

  console.log(`Created licence ${licenceId}${options.title ? ` (${options.title})` : ''}`);
  console.log(`Next: ss3 api-key create --licence ${licenceId}`);

  await db.destroy();
}

async function runLicenceList(context: CliContext): Promise<void> {
  const { db } = context;
  const rows = (await db('licences').select().orderBy('id')) as LicenceRow[];

  if (rows.length === 0) {
    console.log('No licences. Create one with: ss3 licence create --title "My site"');
    await db.destroy();
    return;
  }

  const table = new Table({
    head: ['ID', 'Title', 'Quota/day', 'Active', 'Admin', 'Unmetered', 'Keys'],
  });

  const keyCounts = (await db('api_keys')
    .select('licence_id')
    .count({ total: '*' })
    .groupBy('licence_id')) as { licence_id: number; total: number }[];
  const countFor = new Map(keyCounts.map((entry) => [entry.licence_id, Number(entry.total)]));

  for (const row of rows) {
    table.push([
      row.id,
      row.title ?? '—',
      row.is_unmetered ? 'unmetered' : row.daily_call_quota.toLocaleString(),
      tick(row.is_active),
      tick(row.is_admin),
      tick(row.is_unmetered),
      countFor.get(row.id) ?? 0,
    ]);
  }

  console.log(table.toString());
  await db.destroy();
}

interface ApiKeyCreateOptions {
  licence: string;
  scopes?: string;
  legacy?: boolean;
  site?: string;
  notes?: string;
  language?: string;
}

/** Split a comma-separated `--scopes` value into names. */
export function parseScopeList(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== ''),
    ),
  ];
}

/** Fail when a key would hold `provision` alongside any other scope. */
export function assertProvisionAlone(scopeNames: readonly string[]): void {
  if (scopeNames.includes(PROVISION_SCOPE) && scopeNames.length > 1) {
    throw new Error(
      `A key holding ${PROVISION_SCOPE} may hold no other scope. Create provisioner keys with: ss3 provisioner create`,
    );
  }
}

/** Map scope names to ids, failing with the valid names when any is unknown. */
async function scopeIdsFor(connection: Knex, names: string[]): Promise<number[]> {
  const rows = (await connection('scopes').select('id', 'name')) as { id: number; name: string }[];
  const idByName = new Map(rows.map((row) => [row.name, row.id]));
  const unknown = names.filter((name) => !idByName.has(name));

  if (unknown.length > 0) {
    throw new Error(
      `Unknown scope(s): ${unknown.join(', ')}. Valid: ${rows.map((row) => row.name).join(', ')}`,
    );
  }

  return names.map((name) => idByName.get(name) as number);
}

/** The id of `domainArgument`'s site, which must belong to `licenceId`. */
async function siteIdForPin(
  connection: Knex,
  domainArgument: string,
  licenceId: number,
): Promise<number> {
  const domain = siteDomainFrom(domainArgument);
  if (domain === null) {
    throw new Error(
      `"${domainArgument}" is not a site domain (expected something like example.com)`,
    );
  }
  const site = (await connection('sites').where({ domain }).first('id', 'account_id')) as
    { id: number; account_id: number } | undefined;
  if (!site) {
    throw new Error(
      `No site ${domain}. Create it with: ss3 sites assign ${domain} --account ${licenceId}`,
    );
  }
  if (Number(site.account_id) !== licenceId) {
    throw new Error(`${domain} belongs to account ${site.account_id}, not ${licenceId}.`);
  }
  return Number(site.id);
}

/** The scope names each key holds, keyed by key id. */
async function scopesByKey(connection: Knex, keyIds: number[]): Promise<Map<number, string[]>> {
  const rows = (await connection('api_key_scopes')
    .join('scopes', 'scopes.id', 'api_key_scopes.scope_id')
    .whereIn('api_key_scopes.api_key_id', keyIds)
    .orderBy('scopes.id')
    .select('api_key_scopes.api_key_id', 'scopes.name')) as {
    api_key_id: number;
    name: string;
  }[];

  const scopes = new Map<number, string[]>();
  for (const row of rows) {
    const names = scopes.get(row.api_key_id) ?? [];
    names.push(row.name);
    scopes.set(row.api_key_id, names);
  }
  return scopes;
}

async function runApiKeyCreate(context: CliContext, options: ApiKeyCreateOptions): Promise<void> {
  const { db } = context;
  const licenceId = Number.parseInt(options.licence, 10);
  if (Number.isNaN(licenceId)) {
    throw new Error(`--licence must be a licence id, got "${options.licence}"`);
  }

  const licence = (await db('licences').where({ id: licenceId }).first('id', 'title')) as
    { id: number; title: string | null } | undefined;
  if (!licence) {
    throw new Error(`No licence with id ${licenceId}. List them with: ss3 licence list`);
  }

  const scopeNames =
    options.scopes === undefined ? [...DEFAULT_KEY_SCOPES] : parseScopeList(options.scopes);
  assertProvisionAlone(scopeNames);
  const scopeIds = await scopeIdsFor(db, scopeNames);
  const siteId =
    options.site === undefined ? null : await siteIdForPin(db, options.site, licenceId);
  const key = options.legacy ? generateLegacyApiKey() : generatePrefixedApiKey();

  // Only the hash is stored: the key is shown once, below, and never again.
  const row: Record<string, unknown> = {
    licence_id: licenceId,
    site_id: siteId,
    key_hash: hashApiKey(key),
    key_hint: apiKeyHint(key),
    is_active: 1,
    // ⚠ Stored per key and passed through the whole scoring core, but never
    // honoured by any lookup — see BadWordsLookup. Defaulted, never detected.
    language: options.language ?? 'en',
  };
  if (options.notes) {
    row['notes'] = options.notes;
  }

  await db.transaction(async (transaction) => {
    const [insertedId] = await transaction('api_keys').insert(row);
    const keyId = Number(insertedId);
    if (scopeIds.length > 0) {
      await transaction('api_key_scopes').insert(
        scopeIds.map((scopeId) => ({ api_key_id: keyId, scope_id: scopeId })),
      );
    }
  });

  console.log(
    `Created API key for licence ${licenceId}${licence.title ? ` (${licence.title})` : ''}`,
  );
  console.log(`Scopes: ${scopeNames.join(', ') || 'none'}`);
  if (options.site !== undefined) {
    console.log(`Pinned to: ${siteDomainFrom(options.site) ?? options.site} (X-Caller is ignored)`);
  }
  console.log('');
  console.log(`  ${key}`);
  console.log('');
  console.log('Copy it now: only its hash is stored, so it cannot be shown again.');
  if (options.legacy) {
    console.log('Send it as Authorization: Bearer on /v3, or X-ApiKey on the legacy routes.');
  } else {
    console.log('Send it as Authorization: Bearer on /v3. Legacy routes do not accept ss_ keys.');
  }

  await db.destroy();
}

async function runApiKeyList(context: CliContext, options: { licence?: string }): Promise<void> {
  const { db } = context;
  const query = db('api_keys')
    .leftJoin('sites', 'sites.id', 'api_keys.site_id')
    .select({
      id: 'api_keys.id',
      licence_id: 'api_keys.licence_id',
      key_hint: 'api_keys.key_hint',
      is_active: 'api_keys.is_active',
      notes: 'api_keys.notes',
      pinned_domain: 'sites.domain',
    })
    .orderBy('api_keys.id');
  if (options.licence !== undefined) {
    const licenceId = Number.parseInt(options.licence, 10);
    if (Number.isNaN(licenceId)) {
      throw new Error(`--licence must be a licence id, got "${options.licence}"`);
    }
    void query.where('api_keys.licence_id', licenceId);
  }

  const rows = (await query) as ApiKeyRow[];

  if (rows.length === 0) {
    console.log('No API keys. Create one with: ss3 api-key create --licence <id>');
    await db.destroy();
    return;
  }

  const scopes = await scopesByKey(
    db,
    rows.map((row) => row.id),
  );
  const table = new Table({
    head: ['ID', 'Licence', 'Key', 'Active', 'Scopes', 'Pinned to', 'Notes'],
  });

  for (const row of rows) {
    table.push([
      row.id,
      row.licence_id,
      row.key_hint ?? '—',
      tick(row.is_active),
      (scopes.get(row.id) ?? []).join(', ') || '—',
      row.pinned_domain ?? '—',
      row.notes ?? '—',
    ]);
  }

  console.log(table.toString());
  console.log('Keys are masked. The full value is shown only when it is created.');
  await db.destroy();
}

/** Parse a positive key id argument. */
function parseKeyId(value: string): number {
  const keyId = Number.parseInt(value, 10);
  if (Number.isNaN(keyId) || keyId <= 0 || String(keyId) !== value.trim()) {
    throw new Error(`Expected an API key id, got "${value}". List them with: ss3 api-key list`);
  }
  return keyId;
}

async function runApiKeyScopes(
  context: CliContext,
  keyIdArgument: string,
  options: { add?: string; remove?: string },
): Promise<void> {
  const { db } = context;
  const keyId = parseKeyId(keyIdArgument);
  const key = (await db('api_keys').where({ id: keyId }).first('id')) as { id: number } | undefined;
  if (!key) {
    throw new Error(`No API key with id ${keyId}.`);
  }

  const additions =
    options.add === undefined ? [] : await scopeIdsFor(db, parseScopeList(options.add));
  const removals =
    options.remove === undefined ? [] : await scopeIdsFor(db, parseScopeList(options.remove));

  const removedNames = new Set(options.remove === undefined ? [] : parseScopeList(options.remove));
  const resultingNames = new Set([
    ...((await scopesByKey(db, [keyId])).get(keyId) ?? []).filter(
      (name) => !removedNames.has(name),
    ),
    ...(options.add === undefined ? [] : parseScopeList(options.add)),
  ]);
  assertProvisionAlone([...resultingNames]);

  await db.transaction(async (transaction) => {
    if (additions.length > 0) {
      await transaction('api_key_scopes')
        .insert(additions.map((scopeId) => ({ api_key_id: keyId, scope_id: scopeId })))
        .onConflict()
        .ignore();
    }
    if (removals.length > 0) {
      await transaction('api_key_scopes')
        .where({ api_key_id: keyId })
        .whereIn('scope_id', removals)
        .delete();
    }
  });

  const current = (await scopesByKey(db, [keyId])).get(keyId) ?? [];
  console.log(`API key ${keyId} scopes: ${current.join(', ') || 'none'}`);
  await db.destroy();
}

async function runApiKeyPin(
  context: CliContext,
  keyIdArgument: string,
  domainArgument: string | undefined,
  options: { clear?: boolean },
): Promise<void> {
  const { db } = context;
  const keyId = parseKeyId(keyIdArgument);
  const key = (await db('api_keys').where({ id: keyId }).first('id', 'licence_id')) as
    { id: number; licence_id: number } | undefined;
  if (!key) {
    throw new Error(`No API key with id ${keyId}.`);
  }
  if (Boolean(options.clear) === (domainArgument !== undefined)) {
    throw new Error('Give a domain to pin the key to, or --clear.');
  }

  const siteId = options.clear
    ? null
    : await siteIdForPin(db, domainArgument as string, Number(key.licence_id));
  await db('api_keys').where({ id: keyId }).update({ site_id: siteId });

  console.log(
    siteId === null
      ? `API key ${keyId} is no longer pinned; X-Caller names its site.`
      : `API key ${keyId} is pinned to ${siteDomainFrom(domainArgument as string)}; X-Caller is ignored.`,
  );
  await db.destroy();
}

async function runApiKeyNetworks(
  context: CliContext,
  keyIdArgument: string,
  options: { add?: string; remove?: string; clear?: boolean },
): Promise<void> {
  const { db } = context;
  const keyId = parseKeyId(keyIdArgument);
  const key = (await db('api_keys').where({ id: keyId }).first('id')) as { id: number } | undefined;
  if (!key) {
    throw new Error(`No API key with id ${keyId}.`);
  }
  if (options.clear && (options.add !== undefined || options.remove !== undefined)) {
    throw new Error('Give --clear on its own, or --add and --remove.');
  }

  const additions = networksOption(options.add === undefined ? [] : parseScopeList(options.add));
  const removals = networksOption(
    options.remove === undefined ? [] : parseScopeList(options.remove),
  );

  const existing = options.clear
    ? []
    : ((await db('api_key_allowed_networks')
        .where({ api_key_id: keyId })
        .pluck('cidr')) as string[]);
  const resulting = new Set([...existing, ...additions].filter((cidr) => !removals.includes(cidr)));
  // The licence query reads these through GROUP_CONCAT, which truncates at 1024 bytes by default.
  if (resulting.size > MAX_NETWORKS_PER_KEY) {
    throw new Error(
      `That would give API key ${keyId} ${resulting.size} networks; at most ` +
        `${MAX_NETWORKS_PER_KEY} are allowed. Remove some, or use wider CIDRs.`,
    );
  }

  await db.transaction(async (transaction) => {
    if (options.clear) {
      await transaction('api_key_allowed_networks').where({ api_key_id: keyId }).delete();
    }
    if (additions.length > 0) {
      await transaction('api_key_allowed_networks')
        .insert(additions.map((cidr) => ({ api_key_id: keyId, cidr })))
        .onConflict()
        .ignore();
    }
    if (removals.length > 0) {
      await transaction('api_key_allowed_networks')
        .where({ api_key_id: keyId })
        .whereIn('cidr', removals)
        .delete();
    }
  });

  const current = (await db('api_key_allowed_networks')
    .where({ api_key_id: keyId })
    .orderBy('cidr')
    .pluck('cidr')) as string[];
  console.log(`API key ${keyId} may be used from: ${current.join(', ') || 'anywhere'}`);
  await db.destroy();
}

async function runApiKeyRevoke(
  context: CliContext,
  key: string | undefined,
  options: { id?: string },
): Promise<void> {
  const { db } = context;
  let query;
  if (options.id !== undefined) {
    query = db('api_keys').where({ id: parseKeyId(options.id) });
  } else if (key) {
    // Match how the legacy API reads a key, so one pasted from anywhere still resolves.
    const trimmed = key.trim();
    const presented = trimmed.startsWith('ss_') ? trimmed : trimmed.replace(/[^a-zA-Z0-9]/g, '');
    query = db('api_keys').where({ key_hash: hashApiKey(presented) });
  } else {
    throw new Error('Give the key, or --id <id>.');
  }

  const updated = await query.update({ is_active: 0 });
  if (updated === 0) {
    throw new Error('No API key matched.');
  }

  console.log(`Revoked ${updated} API key(s).`);
  await db.destroy();
}

async function runApiKeyRehash(context: CliContext): Promise<void> {
  const { db } = context;
  // Rows inserted by hand carry a plaintext key with a missing or wrong hash.
  const updated = await db('api_keys')
    .whereNotNull('key')
    .andWhere((builder) => {
      void builder.whereNull('key_hash').orWhereRaw('key_hash <> UNHEX(SHA2(`key`, 256))');
    })
    .update({
      key_hash: db.raw('UNHEX(SHA2(`key`, 256))'),
      key_hint: db.raw("CONCAT(LEFT(`key`, 4), '…', RIGHT(`key`, 4))"),
    });

  console.log(`Rehashed ${updated} API key(s).`);
  await db.destroy();
}

export function registerLicenceCommands(context: CliContext, program: Command): void {
  const licence = program.command('licence').description('Manage licences (API accounts)');

  licence
    .command('create')
    .description('Create a licence')
    .option('--title <title>', 'human-readable name, e.g. the site it is for')
    .option('--quota <calls>', 'daily call quota (default 10000)')
    .option('--admin', 'grant admin rights (reset endpoints, bad-network listing)')
    .option('--unmetered', 'exempt from the daily quota')
    .option('--inactive', 'create it disabled')
    .action(runLicenceCreate.bind(null, context));

  licence
    .command('list')
    .description('List licences and their key counts')
    .action(runLicenceList.bind(null, context));

  const apiKey = program.command('api-key').description('Manage API keys');

  apiKey
    .command('create')
    .description('Create an API key for a licence')
    .requiredOption('--licence <id>', 'the licence the key belongs to')
    .option('--scopes <names>', `comma-separated scopes (default ${DEFAULT_KEY_SCOPES.join(',')})`)
    .option('--legacy', 'a 32-character key that legacy X-ApiKey routes also accept')
    .option('--site <domain>', "pin the key to one of the licence's sites")
    .option('--notes <notes>', 'what this key is for')
    .option('--language <code>', 'two-letter code, stored but never honoured (default en)')
    .action(runApiKeyCreate.bind(null, context));

  apiKey
    .command('list')
    .description('List API keys, masked, with their scopes')
    .option('--licence <id>', 'only keys for this licence')
    .action(runApiKeyList.bind(null, context));

  apiKey
    .command('scopes <id>')
    .description("Show or change an API key's scopes")
    .option('--add <names>', 'comma-separated scopes to grant')
    .option('--remove <names>', 'comma-separated scopes to withdraw')
    .action(runApiKeyScopes.bind(null, context));

  apiKey
    .command('pin <id> [domain]')
    .description('Pin an API key to a site, or clear its pin')
    .option('--clear', 'remove the pin, so X-Caller names the site again')
    .action(runApiKeyPin.bind(null, context));

  apiKey
    .command('networks <id>')
    .description('Show or change the addresses and CIDRs an API key may be used from')
    .option('--add <cidrs>', 'comma-separated addresses or CIDRs to allow')
    .option('--remove <cidrs>', 'comma-separated addresses or CIDRs to withdraw')
    .option('--clear', 'allow the key from anywhere again')
    .action(runApiKeyNetworks.bind(null, context));

  apiKey
    .command('revoke [key]')
    .description('Deactivate an API key, by value or by id')
    .option('--id <id>', 'the key id, from ss3 api-key list')
    .action(runApiKeyRevoke.bind(null, context));

  apiKey
    .command('rehash')
    .description('Hash keys inserted by hand with only a plaintext value')
    .action(runApiKeyRehash.bind(null, context));
}
