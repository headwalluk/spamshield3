/**
 * ss3 provisioner / plans — the shops that create accounts, and the plans they sell.
 *
 * See `docs/accounts-sites-and-keys.md` (*Plans*, *Provisioners*).
 */

import type { Command } from 'commander';
import type { Knex } from 'knex';
import {
  PROVISION_SCOPE,
  apiKeyHint,
  generatePrefixedApiKey,
  hashApiKey,
} from '../../auth/api-keys.js';
import { normaliseNetworkList } from '../../auth/networks.js';
import {
  accountLabel,
  findPlan,
  findAccount,
  formatDateTime,
  parseAccountRef,
  parseCount,
  parseEmail,
  type PlanRow,
} from './accounts.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

/** A provisioner's own reference for an account, as the routes accept it. */
const EXTERNAL_REF_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

/** Collect a repeatable option into a list. */
function collect(value: string, previous: string[] = []): string[] {
  return [
    ...previous,
    ...value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ''),
  ];
}

/** Normalise `--network` values, failing with every invalid one at once. */
export function networksOption(values: readonly string[]): string[] {
  const { networks, invalid } = normaliseNetworkList(values);
  if (invalid.length > 0) {
    throw new Error(`Not addresses or CIDRs: ${invalid.join(', ')}`);
  }
  return networks;
}

/** The id of the `provision` scope. */
async function provisionScopeId(context: CliContext, connection: Knex): Promise<number> {
  const row = (await connection('scopes').where({ name: PROVISION_SCOPE }).first('id')) as
    { id: number } | undefined;
  if (!row) {
    throw new Error('The provision scope is missing. Run: ss3 db migrate');
  }
  return Number(row.id);
}

/** Whether an account holds an active key with the `provision` scope. */
async function isProvisioner(connection: Knex, accountId: number): Promise<boolean> {
  const row = (await connection('api_keys')
    .join('api_key_scopes', 'api_key_scopes.api_key_id', 'api_keys.id')
    .join('scopes', 'scopes.id', 'api_key_scopes.scope_id')
    .where({ 'api_keys.licence_id': accountId, 'scopes.name': PROVISION_SCOPE })
    .first('api_keys.id')) as { id: number } | undefined;
  return row !== undefined;
}

interface ProvisionerCreateOptions {
  name: string;
  email?: string;
  network?: string[];
  anyNetwork?: boolean;
}

async function runProvisionerCreate(
  context: CliContext,
  options: ProvisionerCreateOptions,
): Promise<void> {
  const { db } = context;
  const networks = networksOption(options.network ?? []);
  if (networks.length === 0 && !options.anyNetwork) {
    throw new Error(
      'Give the shop’s addresses with --network (repeatable), or --any-network for testing.',
    );
  }
  if (networks.length > 0 && options.anyNetwork) {
    throw new Error('Give --network or --any-network, not both.');
  }

  const email = options.email === undefined ? null : parseEmail(options.email, '--email');
  const scopeId = await provisionScopeId(context, db);
  const key = generatePrefixedApiKey();

  const { accountId, keyId } = await db.transaction(async (transaction) => {
    const [insertedAccountId] = await transaction('licences').insert({
      title: options.name,
      name: options.name,
      email,
      // Provisioning routes aren't metered; no quota and no sites keep the account inert otherwise.
      daily_call_quota: 0,
      max_sites: 0,
      is_active: 1,
      is_admin: 0,
      is_unmetered: 0,
      can_create_api_keys: 0,
      can_create_always_allow_ips: 0,
      can_create_always_allow_ip_groups: 0,
    });
    const newAccountId = Number(insertedAccountId);
    const [insertedKeyId] = await transaction('api_keys').insert({
      licence_id: newAccountId,
      key_hash: hashApiKey(key),
      key_hint: apiKeyHint(key),
      is_active: 1,
      notes: 'provisioner',
      language: 'en',
    });
    const newKeyId = Number(insertedKeyId);
    await transaction('api_key_scopes').insert({ api_key_id: newKeyId, scope_id: scopeId });
    if (networks.length > 0) {
      await transaction('api_key_allowed_networks').insert(
        networks.map((cidr) => ({ api_key_id: newKeyId, cidr })),
      );
    }
    return { accountId: newAccountId, keyId: newKeyId };
  });

  console.log(`Created provisioner account ${accountId} (${options.name}) with key ${keyId}`);
  console.log(`Allowed from: ${networks.join(', ') || 'anywhere'}`);
  console.log('');
  console.log(`  ${key}`);
  console.log('');
  console.log('Copy it now: only its hash is stored. It holds the provision scope only, on /v3.');
  await db.destroy();
}

async function runProvisionerList(context: CliContext): Promise<void> {
  const { db } = context;
  const rows = (await db('licences')
    .join('api_keys', 'api_keys.licence_id', 'licences.id')
    .join('api_key_scopes', 'api_key_scopes.api_key_id', 'api_keys.id')
    .join('scopes', 'scopes.id', 'api_key_scopes.scope_id')
    .where('scopes.name', PROVISION_SCOPE)
    .orderBy(['licences.id', 'api_keys.id'])
    .select({
      accountId: 'licences.id',
      title: 'licences.title',
      email: 'licences.email',
      keyId: 'api_keys.id',
      hint: 'api_keys.key_hint',
      isActive: 'api_keys.is_active',
      networks: db.raw(
        "(SELECT GROUP_CONCAT(cidr ORDER BY cidr SEPARATOR ', ') FROM api_key_allowed_networks WHERE api_key_id = api_keys.id)",
      ),
      accounts: db.raw(
        '(SELECT COUNT(*) FROM licences AS owned WHERE owned.provisioned_by_account_id = licences.id)',
      ),
    })) as Array<{
    accountId: number;
    title: string | null;
    email: string | null;
    keyId: number;
    hint: string | null;
    isActive: number;
    networks: string | null;
    accounts: number | string;
  }>;

  if (rows.length === 0) {
    console.log('No provisioners. Create one with: ss3 provisioner create --name … --network …');
  } else {
    const table = new Table({
      head: ['Account', 'Name', 'Key', 'Active', 'Allowed from', 'Accounts'],
    });
    for (const row of rows) {
      table.push([
        row.accountId,
        accountLabel({ id: row.accountId, email: row.email, title: row.title }),
        `${row.keyId} ${row.hint ?? ''}`.trim(),
        row.isActive ? 'yes' : 'no',
        row.networks ?? 'anywhere',
        Number(row.accounts),
      ]);
    }
    console.log(table.toString());
  }
  await db.destroy();
}

async function runProvisionerDisable(context: CliContext, accountArgument: string): Promise<void> {
  const { db } = context;
  const account = await findAccount(db, parseAccountRef(accountArgument));
  const scopeId = await provisionScopeId(context, db);
  const revoked = await db('api_keys')
    .where({ licence_id: account.id, is_active: 1 })
    .whereIn('id', db('api_key_scopes').where({ scope_id: scopeId }).select('api_key_id'))
    .update({ is_active: 0 });

  console.log(
    `Revoked ${revoked} provisioner key(s) on account ${account.id}. Its accounts carry on working.`,
  );
  await db.destroy();
}

async function runProvisionerAdopt(
  context: CliContext,
  accountArgument: string,
  options: { provisioner: string; ref: string },
): Promise<void> {
  const { db } = context;
  const account = await findAccount(db, parseAccountRef(accountArgument));
  const provisioner = await findAccount(db, parseAccountRef(options.provisioner));
  const ref = options.ref.trim();
  const current = (await db('licences')
    .where({ id: account.id })
    .first('provisioned_by_account_id')) as {
    provisioned_by_account_id: number | null;
  };

  const problems: string[] = [];
  if (!EXTERNAL_REF_PATTERN.test(ref)) {
    problems.push('--ref must be 1–64 letters, digits, dots, colons, underscores or hyphens.');
  }
  if (!(await isProvisioner(db, provisioner.id))) {
    problems.push(`Account ${provisioner.id} has no provisioner key.`);
  }
  if (account.is_admin || account.is_unmetered) {
    problems.push(`Account ${account.id} is admin or unmetered; a provisioner may not manage it.`);
  }
  if (await isProvisioner(db, account.id)) {
    problems.push(`Account ${account.id} is itself a provisioner.`);
  }
  if (current.provisioned_by_account_id !== null) {
    problems.push(
      `Account ${account.id} is already managed by provisioner ${current.provisioned_by_account_id}.`,
    );
  }
  const refHolder = (await db('licences')
    .where({ provisioned_by_account_id: provisioner.id, external_ref: ref })
    .first('id')) as { id: number } | undefined;
  if (refHolder) {
    problems.push(
      `Provisioner ${provisioner.id} already uses --ref ${ref} for account ${refHolder.id}.`,
    );
  }
  if (problems.length > 0) {
    throw new Error(problems.join('\n'));
  }

  await db('licences')
    .where({ id: account.id })
    .update({ provisioned_by_account_id: provisioner.id, external_ref: ref });
  console.log(
    `Account ${account.id} is now managed by provisioner ${provisioner.id} as ${ref}. ` +
      'With no plan it shows as custom; set one with: ss3 accounts update <id> --plan …',
  );
  await db.destroy();
}

async function runProvisionerLog(
  context: CliContext,
  options: {
    provisioner?: string;
    account?: string;
    days?: string;
  },
): Promise<void> {
  const { db } = context;
  const days = parseCount(options.days ?? '7', '--days') ?? 7;
  const query = db('provisioning_log')
    .join('provisioning_actions', 'provisioning_actions.id', 'provisioning_log.action_id')
    .where('provisioning_log.created_at', '>=', db.raw('NOW() - INTERVAL ? DAY', [days]))
    .orderBy('provisioning_log.id')
    .select({
      createdAt: 'provisioning_log.created_at',
      provisioner: 'provisioning_log.provisioner_account_id',
      account: 'provisioning_log.account_id',
      action: 'provisioning_actions.name',
      source: 'provisioning_log.source_address',
      detail: 'provisioning_log.detail',
    });
  if (options.provisioner !== undefined) {
    void query.where(
      'provisioning_log.provisioner_account_id',
      (await findAccount(db, parseAccountRef(options.provisioner))).id,
    );
  }
  if (options.account !== undefined) {
    void query.where(
      'provisioning_log.account_id',
      (await findAccount(db, parseAccountRef(options.account))).id,
    );
  }

  const rows = (await query) as Array<{
    createdAt: Date;
    provisioner: number;
    account: number | null;
    action: string;
    source: string;
    detail: string | null;
  }>;
  const table = new Table({
    head: ['When (UTC)', 'Provisioner', 'Account', 'Action', 'From', 'Detail'],
  });
  for (const row of rows) {
    const detail = row.detail ?? '';
    table.push([
      formatDateTime(row.createdAt),
      row.provisioner,
      row.account ?? '—',
      row.action,
      row.source,
      detail.length > 80 ? `${detail.slice(0, 79)}…` : detail,
    ]);
  }
  console.log(rows.length === 0 ? `No provisioning in the last ${days} day(s).` : table.toString());
  await db.destroy();
}

const limit = (value: number | null): string => (value === null ? '—' : value.toLocaleString());

async function runPlansList(context: CliContext): Promise<void> {
  const { db } = context;
  const plans = (await db('plans').orderBy('id').select()) as PlanRow[];
  const counts = (await db('licences')
    .whereNotNull('plan_id')
    .select('plan_id')
    .count({ total: '*' })
    .groupBy('plan_id')) as Array<{ plan_id: number; total: number | string }>;
  const countFor = new Map(counts.map((entry) => [Number(entry.plan_id), Number(entry.total)]));

  const table = new Table({
    head: ['Name', 'Title', 'Calls/day', 'Max sites', 'Max keys', 'Shop may apply', 'Accounts'],
  });
  for (const plan of plans) {
    table.push([
      plan.name,
      plan.title,
      plan.is_provisionable ? limit(plan.daily_call_quota) : 'per account',
      plan.is_provisionable ? limit(plan.max_sites) : 'per account',
      plan.is_provisionable ? limit(plan.max_keys) : 'per account',
      plan.is_provisionable ? 'yes' : 'no',
      countFor.get(Number(plan.id)) ?? 0,
    ]);
  }
  console.log(table.toString());
  await db.destroy();
}

async function runPlansUpdate(
  context: CliContext,
  name: string,
  options: { title?: string; quota?: string; maxSites?: string; maxKeys?: string },
): Promise<void> {
  const { db } = context;
  const plan = await findPlan(db, name);
  if (!plan.is_provisionable) {
    throw new Error(
      `The ${plan.name} plan has no limits of its own; set them per account with ss3 accounts update.`,
    );
  }

  const columns: Record<string, unknown> = {};
  if (options.title !== undefined) {
    columns['title'] = options.title.trim();
  }
  if (options.quota !== undefined) {
    columns['daily_call_quota'] = parseCount(options.quota, '--quota');
  }
  if (options.maxSites !== undefined) {
    columns['max_sites'] = parseCount(options.maxSites, '--max-sites', true);
  }
  if (options.maxKeys !== undefined) {
    columns['max_keys'] = parseCount(options.maxKeys, '--max-keys', true);
  }
  if (Object.keys(columns).length === 0) {
    throw new Error('Nothing to change. See: ss3 plans update --help');
  }

  const reapplied = await db.transaction(async (transaction) => {
    await transaction('plans').where({ id: plan.id }).update(columns);
    const updated = (await transaction('plans').where({ id: plan.id }).first()) as PlanRow;
    return transaction('licences')
      .where({ plan_id: plan.id })
      .update({
        daily_call_quota: updated.daily_call_quota ?? 0,
        max_sites: updated.max_sites,
        max_keys: updated.max_keys,
      });
  });

  console.log(
    `Updated plan ${plan.name}: ${Object.keys(columns).join(', ')}. Re-applied to ${reapplied} account(s).`,
  );
  await db.destroy();
}

export function registerProvisioningCommands(context: CliContext, program: Command): void {
  const provisioner = program
    .command('provisioner')
    .description('Manage provisioners: shops that create accounts and keys over /v3/provisioning');

  provisioner
    .command('create')
    .description('Create a provisioner account and its provision-only key')
    .requiredOption('--name <name>', 'the shop, e.g. spamshield.cloud')
    .option('--email <email>', 'a contact address for the account')
    .option('--network <cidr>', 'an address or CIDR the key may be used from (repeatable)', collect)
    .option('--any-network', 'let the key be used from anywhere (testing only)')
    .action(runProvisionerCreate.bind(null, context));

  provisioner
    .command('list')
    .description('List provisioners and their keys')
    .action(runProvisionerList.bind(null, context));

  provisioner
    .command('disable <account>')
    .description("Revoke a provisioner's keys; the accounts it created keep working")
    .action(runProvisionerDisable.bind(null, context));

  provisioner
    .command('adopt <account>')
    .description('Put an existing account under a provisioner, e.g. an ss2-era customer')
    .requiredOption('--provisioner <account>', 'the provisioner account, by id or email')
    .requiredOption('--ref <ref>', "the shop's own reference for this customer")
    .action(runProvisionerAdopt.bind(null, context));

  provisioner
    .command('log')
    .description('Show what provisioners have done')
    .option('--provisioner <account>', 'only this provisioner')
    .option('--account <account>', 'only this account')
    .option('--days <days>', 'how far back (default 7)')
    .action(runProvisionerLog.bind(null, context));

  const plans = program
    .command('plans')
    .alias('plan')
    .description('Manage the plans provisioners sell');

  plans
    .command('list')
    .description('List plans and how many accounts are on each')
    .action(runPlansList.bind(null, context));

  plans
    .command('update <name>')
    .description("Change a plan's limits, re-applying them to every account on it")
    .option('--title <title>', 'the name customers see')
    .option('--quota <calls>', 'calls per UTC day')
    .option('--max-sites <count>', 'site limit, or "none"')
    .option('--max-keys <count>', 'active key limit, or "none"')
    .action(runPlansUpdate.bind(null, context));
}
