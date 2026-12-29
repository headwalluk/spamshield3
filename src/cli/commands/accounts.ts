/**
 * ss3 accounts — the people and organisations that own sites and keys.
 *
 * See `docs/accounts-sites-and-keys.md` (*Accounts*). Accounts are rows in `licences`, which
 * `ss3 licence` also manages.
 */

import type { Command } from 'commander';
import type { Knex } from 'knex';
import { EMAIL_PATTERN } from '../../auth/api-keys.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

/** Weekday names in ISO order, matching the `weekdays` lookup ids (Monday is 1). */
export const WEEKDAY_NAMES = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

/** An `<id|email>` argument: a numeric id, or an email address. */
export type AccountRef = { id: number } | { email: string };

/** Parse an `<id|email>` argument. */
export function parseAccountRef(value: string): AccountRef {
  const trimmed = value.trim();
  let ref: AccountRef;
  if (/^\d+$/.test(trimmed)) {
    ref = { id: Number.parseInt(trimmed, 10) };
  } else if (EMAIL_PATTERN.test(trimmed)) {
    ref = { email: trimmed.toLowerCase() };
  } else {
    throw new Error(`Expected an account id or email address, got "${value}"`);
  }
  return ref;
}

/** Validate and lower-case an email address option. */
export function parseEmail(value: string, optionName: string): string {
  const trimmed = value.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(trimmed)) {
    throw new Error(`${optionName} must be an email address, got "${value}"`);
  }
  return trimmed;
}

/** A weekday name (or its first three letters) to its lookup id; `none` is null. */
export function parseWeekday(value: string): number | null {
  const lowered = value.trim().toLowerCase();
  const index = WEEKDAY_NAMES.findIndex(
    (name) => name === lowered || (lowered.length >= 3 && name.startsWith(lowered)),
  );
  if (lowered !== 'none' && index === -1) {
    throw new Error(`--report-weekday must be a weekday or "none", got "${value}"`);
  }
  return lowered === 'none' ? null : index + 1;
}

/** A non-negative whole number option; `none` is null where `allowNone` says so. */
export function parseCount(value: string, optionName: string, allowNone = false): number | null {
  const trimmed = value.trim().toLowerCase();
  if (allowNone && trimmed === 'none') {
    return null;
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `${optionName} must be a whole number${allowNone ? ' or "none"' : ''}, got "${value}"`,
    );
  }
  return Number.parseInt(trimmed, 10);
}

export interface AccountRow {
  id: number;
  title: string | null;
  email: string | null;
  name: string | null;
  reporting_email: string | null;
  reporting_cc: string | null;
  reporting_weekday_id: number | null;
  daily_call_quota: number;
  is_active: number;
  is_admin: number;
  is_unmetered: number;
  is_paused: number;
  is_blocked: number;
  max_sites: number | null;
  created_at: Date | null;
  last_seen_at: Date | null;
  plan_id: number | null;
  max_keys: number | null;
  provisioned_by_account_id: number | null;
  external_ref: string | null;
}

export interface PlanRow {
  id: number;
  name: string;
  title: string;
  daily_call_quota: number | null;
  max_sites: number | null;
  max_keys: number | null;
  is_provisionable: number;
}

/** Find a plan by name, failing with the valid names. */
export async function findPlan(connection: Knex, name: string): Promise<PlanRow> {
  const plans = (await connection('plans').orderBy('id').select()) as PlanRow[];
  const plan = plans.find((entry) => entry.name === name.trim().toLowerCase());
  if (!plan) {
    throw new Error(`No plan "${name}". Plans: ${plans.map((entry) => entry.name).join(', ')}`);
  }
  return plan;
}

/**
 * The plan columns for `--plan`, checked against the limit options.
 *
 * A fixed plan sets the quota and limits itself, so they can't also be given; `custom` takes them
 * from the options. `currentPlanId` is the account's plan when `--plan` is absent.
 */
async function planColumns(
  connection: Knex,
  options: AccountOptions,
  currentPlanId: number | null,
): Promise<Record<string, unknown>> {
  const plan =
    options.plan !== undefined
      ? await findPlan(connection, options.plan)
      : currentPlanId === null
        ? undefined
        : ((await connection('plans').where({ id: currentPlanId }).first()) as PlanRow | undefined);
  const givesLimits =
    options.quota !== undefined || options.maxSites !== undefined || options.maxKeys !== undefined;
  const columns: Record<string, unknown> = {};

  if (plan?.is_provisionable && givesLimits) {
    throw new Error(
      `The ${plan.name} plan sets the quota and limits. Change the plan with ss3 plans update, ` +
        'or move the account to --plan custom to set them by hand.',
    );
  }
  if (plan && options.plan !== undefined) {
    columns['plan_id'] = plan.id;
  }
  if (plan?.is_provisionable && options.plan !== undefined) {
    columns['daily_call_quota'] = plan.daily_call_quota ?? 0;
    columns['max_sites'] = plan.max_sites;
    columns['max_keys'] = plan.max_keys;
  }
  return columns;
}

/** Find an account by id or email, failing with a pointer to `ss3 accounts list`. */
export async function findAccount(connection: Knex, ref: AccountRef): Promise<AccountRow> {
  const row = (await connection('licences').where(ref).first()) as AccountRow | undefined;
  if (!row) {
    const described = 'id' in ref ? `id ${ref.id}` : ref.email;
    throw new Error(`No account with ${described}. List them with: ss3 accounts list`);
  }
  return row;
}

/** Fail when another account already has `email`. */
async function assertEmailFree(
  connection: Knex,
  email: unknown,
  exceptAccountId?: number,
): Promise<void> {
  if (typeof email === 'string') {
    const query = connection('licences').where({ email });
    if (exceptAccountId !== undefined) {
      void query.whereNot({ id: exceptAccountId });
    }
    const holder = (await query.first('id')) as { id: number } | undefined;
    if (holder) {
      throw new Error(`Account ${holder.id} already has the email ${email}.`);
    }
  }
}

/** How an account is named in output: its email, else its title, else its id. */
export function accountLabel(row: Pick<AccountRow, 'id' | 'email' | 'title'>): string {
  return row.email ?? row.title ?? `#${row.id}`;
}

const tick = (value: number): string => (value ? 'yes' : 'no');

/** A datetime column for display, or a dash. */
export function formatDateTime(value: Date | null): string {
  return value ? value.toISOString().slice(0, 16).replace('T', ' ') : '—';
}

function weekdayName(weekdayId: number | null): string {
  return weekdayId === null ? 'none' : (WEEKDAY_NAMES[weekdayId - 1] ?? `#${weekdayId}`);
}

interface AccountOptions {
  email?: string;
  name?: string;
  title?: string;
  quota?: string;
  maxSites?: string;
  maxKeys?: string;
  plan?: string;
  reportWeekday?: string;
  reportingEmail?: string;
  reportingCc?: string;
}

/** The column changes the shared create/update options ask for. */
function accountColumns(options: AccountOptions): Record<string, unknown> {
  const columns: Record<string, unknown> = {};
  if (options.email !== undefined) {
    columns['email'] = parseEmail(options.email, '--email');
  }
  if (options.name !== undefined) {
    columns['name'] = options.name.trim() || null;
  }
  if (options.title !== undefined) {
    columns['title'] = options.title.trim() || null;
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
  if (options.reportWeekday !== undefined) {
    columns['reporting_weekday_id'] = parseWeekday(options.reportWeekday);
  }
  if (options.reportingEmail !== undefined) {
    columns['reporting_email'] = parseEmail(options.reportingEmail, '--reporting-email');
  }
  if (options.reportingCc !== undefined) {
    columns['reporting_cc'] = options.reportingCc.trim() || null;
  }
  return columns;
}

interface AccountCreateOptions extends AccountOptions {
  email: string;
  admin?: boolean;
  unmetered?: boolean;
  inactive?: boolean;
}

/** New accounts get a site cap unless they say otherwise; fleet accounts use `none`. */
const DEFAULT_MAX_SITES = '10';

async function runAccountCreate(context: CliContext, options: AccountCreateOptions): Promise<void> {
  const { db } = context;
  const row: Record<string, unknown> = {
    daily_call_quota: 10_000,
    is_active: options.inactive ? 0 : 1,
    is_admin: options.admin ? 1 : 0,
    is_unmetered: options.unmetered ? 1 : 0,
    can_create_api_keys: 0,
    can_create_always_allow_ips: 1,
    can_create_always_allow_ip_groups: 1,
    ...accountColumns(
      options.plan === undefined
        ? { ...options, maxSites: options.maxSites ?? DEFAULT_MAX_SITES }
        : options,
    ),
    ...(await planColumns(db, options, null)),
  };

  await assertEmailFree(db, row['email']);
  const [insertedId] = await db('licences').insert(row);
  const accountId = Number(insertedId);

  console.log(`Created account ${accountId} (${String(row['email'])})`);
  console.log(`Next: ss3 api-key create --licence ${accountId}`);
  await db.destroy();
}

async function runAccountList(context: CliContext): Promise<void> {
  const { db } = context;
  const rows = (await db('licences').select().orderBy('id')) as AccountRow[];
  const siteCounts = (await db('sites')
    .select('account_id')
    .count({ total: '*' })
    .groupBy('account_id')) as { account_id: number; total: number | string }[];
  const keyCounts = (await db('api_keys')
    .where({ is_active: 1 })
    .select('licence_id')
    .count({ total: '*' })
    .groupBy('licence_id')) as { licence_id: number; total: number | string }[];
  const sitesFor = new Map(siteCounts.map((entry) => [entry.account_id, Number(entry.total)]));
  const keysFor = new Map(keyCounts.map((entry) => [entry.licence_id, Number(entry.total)]));

  const table = new Table({
    head: ['ID', 'Email', 'Title', 'Quota/day', 'Sites', 'Keys', 'Flags', 'Last seen'],
  });
  for (const row of rows) {
    const flags = [
      row.is_active ? '' : 'inactive',
      row.is_admin ? 'admin' : '',
      row.is_paused ? 'paused' : '',
      row.is_blocked ? 'blocked' : '',
    ].filter((flag) => flag !== '');
    table.push([
      row.id,
      row.email ?? '—',
      row.title ?? '—',
      row.is_unmetered ? 'unmetered' : row.daily_call_quota.toLocaleString(),
      `${sitesFor.get(row.id) ?? 0}${row.max_sites === null ? '' : ` / ${row.max_sites}`}`,
      keysFor.get(row.id) ?? 0,
      flags.join(', ') || '—',
      formatDateTime(row.last_seen_at),
    ]);
  }

  console.log(table.toString());
  await db.destroy();
}

/** A plan id as its name, or a dash. */
async function planLabel(context: CliContext, planId: number | null): Promise<string> {
  const { db } = context;
  const plan =
    planId === null
      ? undefined
      : ((await db('plans').where({ id: planId }).first('name')) as { name: string } | undefined);
  return plan?.name ?? '—';
}

async function runAccountShow(context: CliContext, refArgument: string): Promise<void> {
  const { db } = context;
  const account = await findAccount(db, parseAccountRef(refArgument));

  const details = new Table();
  details.push(
    ['ID', account.id],
    ['Email', account.email ?? '—'],
    ['Name', account.name ?? '—'],
    ['Title', account.title ?? '—'],
    [
      'Quota',
      account.is_unmetered
        ? 'unmetered'
        : `${account.daily_call_quota.toLocaleString()} calls a day`,
    ],
    ['Plan', await planLabel(context, account.plan_id)],
    ['Max sites', account.max_sites === null ? 'no cap' : account.max_sites],
    ['Max keys', account.max_keys === null ? 'no cap' : account.max_keys],
    [
      'Managed by',
      account.provisioned_by_account_id === null
        ? 'the operator only'
        : `provisioner ${account.provisioned_by_account_id}, as ${account.external_ref ?? '—'}`,
    ],
    [
      'Report',
      `${weekdayName(account.reporting_weekday_id)} to ${account.reporting_email ?? account.email ?? '—'}${account.reporting_cc ? `, cc ${account.reporting_cc}` : ''}`,
    ],
    ['Active', tick(account.is_active)],
    ['Admin', tick(account.is_admin)],
    ['Paused', tick(account.is_paused)],
    ['Blocked', tick(account.is_blocked)],
    ['Created', formatDateTime(account.created_at)],
    ['Last seen', formatDateTime(account.last_seen_at)],
  );
  console.log(details.toString());

  const sites = (await db('sites')
    .where({ account_id: account.id })
    .orderBy('domain')
    .select('id', 'domain', 'title', 'is_dev', 'last_seen_at')) as {
    id: number;
    domain: string;
    title: string | null;
    is_dev: number;
    last_seen_at: Date | null;
  }[];
  console.log(`\nSites (${sites.length})`);
  if (sites.length > 0) {
    const siteTable = new Table({ head: ['ID', 'Domain', 'Title', 'Dev', 'Last seen'] });
    for (const site of sites) {
      siteTable.push([
        site.id,
        site.domain,
        site.title ?? '—',
        tick(site.is_dev),
        formatDateTime(site.last_seen_at),
      ]);
    }
    console.log(siteTable.toString());
  }

  const keys = (await db('api_keys')
    .leftJoin('sites', 'sites.id', 'api_keys.site_id')
    .where('api_keys.licence_id', account.id)
    .orderBy('api_keys.id')
    .select({
      id: 'api_keys.id',
      hint: 'api_keys.key_hint',
      isActive: 'api_keys.is_active',
      notes: 'api_keys.notes',
      pinnedDomain: 'sites.domain',
    })) as {
    id: number;
    hint: string | null;
    isActive: number;
    notes: string | null;
    pinnedDomain: string | null;
  }[];
  console.log(`\nAPI keys (${keys.length})`);
  if (keys.length > 0) {
    const keyTable = new Table({ head: ['ID', 'Key', 'Active', 'Pinned to', 'Notes'] });
    for (const key of keys) {
      keyTable.push([
        key.id,
        key.hint ?? '—',
        tick(key.isActive),
        key.pinnedDomain ?? '—',
        key.notes ?? '—',
      ]);
    }
    console.log(keyTable.toString());
  }

  await db.destroy();
}

interface AccountUpdateOptions extends AccountOptions {
  pause?: boolean;
  unpause?: boolean;
  block?: boolean;
  unblock?: boolean;
  activate?: boolean;
  deactivate?: boolean;
}

/** A pair of opposing switches as a 0/1 column value, or undefined when neither was given. */
function switchValue(
  on: boolean | undefined,
  off: boolean | undefined,
  names: string,
): number | undefined {
  if (on && off) {
    throw new Error(`Give only one of ${names}.`);
  }
  return on ? 1 : off ? 0 : undefined;
}

async function runAccountUpdate(
  context: CliContext,
  refArgument: string,
  options: AccountUpdateOptions,
): Promise<void> {
  const { db } = context;
  const account = await findAccount(db, parseAccountRef(refArgument));
  const columns = {
    ...accountColumns(options),
    ...(await planColumns(db, options, account.plan_id)),
  };

  const switches: Array<[string, number | undefined]> = [
    ['is_paused', switchValue(options.pause, options.unpause, '--pause and --unpause')],
    ['is_blocked', switchValue(options.block, options.unblock, '--block and --unblock')],
    ['is_active', switchValue(options.activate, options.deactivate, '--activate and --deactivate')],
  ];
  for (const [column, value] of switches) {
    if (value !== undefined) {
      columns[column] = value;
    }
  }

  if (Object.keys(columns).length === 0) {
    throw new Error('Nothing to change. See: ss3 accounts update --help');
  }

  await assertEmailFree(db, columns['email'], account.id);
  await db('licences').where({ id: account.id }).update(columns);
  console.log(`Updated account ${account.id}: ${Object.keys(columns).join(', ')}`);
  await db.destroy();
}

/** Add the options create and update share. */
function withAccountOptions(command: Command): Command {
  return command
    .option('--name <name>', 'the person or organisation')
    .option('--title <title>', 'a short label for lists')
    .option('--quota <calls>', 'daily call quota')
    .option(
      '--plan <name>',
      'freelancer, agency or custom (see ss3 plans list); a fixed plan sets the limits',
    )
    .option('--max-sites <count>', 'site limit, or "none"')
    .option('--max-keys <count>', 'active key limit for keys minted by a provisioner, or "none"')
    .option('--report-weekday <day>', 'weekly report day, or "none"')
    .option('--reporting-email <email>', 'where reports go (default: the account email)')
    .option('--reporting-cc <emails>', 'comma-separated copies of each report');
}

export function registerAccountCommands(context: CliContext, program: Command): void {
  const accounts = program
    .command('accounts')
    .alias('account')
    .description('Manage accounts (the rows in licences)');

  withAccountOptions(
    accounts
      .command('create')
      .description('Create an account')
      .requiredOption('--email <email>', 'the account email, unique on this instance'),
  )
    .option('--admin', 'grant admin rights')
    .option('--unmetered', 'exempt from the daily quota')
    .option('--inactive', 'create it disabled')
    .action(runAccountCreate.bind(null, context));

  accounts
    .command('list')
    .description('List accounts with their sites and keys')
    .action(runAccountList.bind(null, context));

  accounts
    .command('show <account>')
    .description('Show an account, its sites and its keys (by id or email)')
    .action(runAccountShow.bind(null, context));

  withAccountOptions(
    accounts
      .command('update <account>')
      .description('Change an account (by id or email)')
      .option('--email <email>', 'the account email'),
  )
    .option('--pause', 'put the account on hold: its keys are refused')
    .option('--unpause', 'take the account off hold')
    .option('--block', 'block the account: its keys are refused, and a provisioner cannot undo it')
    .option('--unblock', 'clear the block')
    .option('--activate', 'let its keys authenticate')
    .option('--deactivate', 'stop its keys authenticating')
    .action(runAccountUpdate.bind(null, context));
}
