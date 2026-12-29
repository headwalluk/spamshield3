/**
 * ss3 sites — the websites requests are attributed to. See `docs/accounts-sites-and-keys.md` (*Sites*).
 */

import type { Command } from 'commander';
import { siteDomainFrom } from '../../sites/domains.js';
import { planSiteImport, type ImportProposal } from '../../sites/import-plan.js';
import {
  accountLabel,
  findAccount,
  formatDateTime,
  parseAccountRef,
  parseCount,
} from './accounts.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

/** How many proposals `import` prints without `--all`. */
const IMPORT_PREVIEW_ROWS = 40;

/** A domain argument, normalised, or an error naming what was wrong. */
function parseDomain(value: string): string {
  const domain = siteDomainFrom(value);
  if (domain === null) {
    throw new Error(`"${value}" is not a site domain (expected something like example.com)`);
  }
  return domain;
}

interface SiteRow {
  id: number;
  account_id: number;
  domain: string;
  title: string | null;
  is_dev: number;
  created_at: Date | null;
  last_seen_at: Date | null;
}

async function findSite(context: CliContext, domain: string): Promise<SiteRow | undefined> {
  const { db } = context;
  return (await db('sites').where({ domain }).first()) as SiteRow | undefined;
}

async function runSiteList(context: CliContext, options: { account?: string }): Promise<void> {
  const { db } = context;
  const query = db('sites')
    .join('licences', 'licences.id', 'sites.account_id')
    .orderBy('sites.domain')
    .select({
      id: 'sites.id',
      domain: 'sites.domain',
      title: 'sites.title',
      isDev: 'sites.is_dev',
      createdAt: 'sites.created_at',
      lastSeenAt: 'sites.last_seen_at',
      accountId: 'licences.id',
      accountEmail: 'licences.email',
      accountTitle: 'licences.title',
    });
  if (options.account !== undefined) {
    const account = await findAccount(db, parseAccountRef(options.account));
    void query.where('sites.account_id', account.id);
  }

  const rows = (await query) as {
    id: number;
    domain: string;
    title: string | null;
    isDev: number;
    createdAt: Date | null;
    lastSeenAt: Date | null;
    accountId: number;
    accountEmail: string | null;
    accountTitle: string | null;
  }[];

  if (rows.length === 0) {
    console.log('No sites. Seed them with: ss3 sites import --dry-run');
  } else {
    const table = new Table({ head: ['ID', 'Domain', 'Account', 'Dev', 'Created', 'Last seen'] });
    for (const row of rows) {
      table.push([
        row.id,
        row.domain,
        `${row.accountId} ${accountLabel({ id: row.accountId, email: row.accountEmail, title: row.accountTitle })}`,
        row.isDev ? 'yes' : 'no',
        formatDateTime(row.createdAt),
        formatDateTime(row.lastSeenAt),
      ]);
    }
    console.log(table.toString());
    console.log(`${rows.length} site(s)`);
  }

  await db.destroy();
}

interface SiteImportOptions {
  account?: string;
  days?: string;
  dryRun?: boolean;
  all?: boolean;
}

function ownerDescription(proposal: ImportProposal): string {
  return proposal.accountId === null
    ? 'none (give --account)'
    : `${proposal.accountId}${proposal.ownerSource === 'allow-list' ? ' (allow-list)' : ''}`;
}

async function runSiteImport(context: CliContext, options: SiteImportOptions): Promise<void> {
  const { db } = context;
  const days = options.days === undefined ? 90 : (parseCount(options.days, '--days') ?? 90);
  const defaultAccount =
    options.account === undefined ? null : await findAccount(db, parseAccountRef(options.account));

  console.log(`Reading the last ${days} days of ip_log, recent_messages and the allow-list…`);
  const callers = (await db('ip_log')
    .where('event_time', '>', db.raw('NOW() - INTERVAL ? DAY', [days]))
    .whereNotNull('caller')
    .groupBy('caller')
    .select('caller')
    .count({ events: '*' })) as { caller: string; events: number | string }[];
  const messageHosts = (await db('recent_messages')
    .groupBy('caller_host_name')
    .select({ host: 'caller_host_name' })
    .count({ messages: '*' })) as { host: string | null; messages: number | string }[];
  const groups = (await db('ip_always_allow').distinct('licence_id', 'group')) as {
    licence_id: number;
    group: string;
  }[];
  const existing = (await db('sites').select('domain')) as { domain: string }[];

  const plan = planSiteImport({
    callers: callers.map((row) => ({ caller: row.caller, events: Number(row.events) })),
    messageHosts: messageHosts.map((row) => ({ host: row.host, messages: Number(row.messages) })),
    groups: groups.map((row) => ({ licenceId: Number(row.licence_id), group: row.group })),
    existingDomains: new Set(existing.map((row) => row.domain)),
    defaultAccountId: defaultAccount?.id ?? null,
  });

  const shown = options.all ? plan.proposals : plan.proposals.slice(0, IMPORT_PREVIEW_ROWS);
  if (shown.length > 0) {
    const table = new Table({
      head: ['Domain', 'Events', 'Messages', 'Allow-list group', 'Owner'],
    });
    for (const proposal of shown) {
      table.push([
        proposal.domain,
        proposal.events.toLocaleString(),
        proposal.messages.toLocaleString(),
        proposal.group ?? '—',
        ownerDescription(proposal),
      ]);
    }
    console.log(table.toString());
  }
  if (shown.length < plan.proposals.length) {
    console.log(`…and ${plan.proposals.length - shown.length} more (--all lists them).`);
  }

  // INSERT IGNORE also drops rows failing the account foreign key, so check owners exist first.
  const ownerIds = [...new Set(plan.proposals.flatMap((proposal) => proposal.accountId ?? []))];
  const existingOwners = new Set(
    ((await db('licences').whereIn('id', ownerIds).select('id')) as { id: number }[]).map((row) =>
      Number(row.id),
    ),
  );
  const missingOwners = ownerIds.filter((ownerId) => !existingOwners.has(ownerId));
  const missingOwnersMessage = `Allow-list groups name licence(s) that don't exist: ${missingOwners.join(', ')}. Remove those groups first (ss3 allow-list remove-group).`;
  if (missingOwners.length > 0 && !options.dryRun) {
    throw new Error(missingOwnersMessage);
  }

  const writable = plan.proposals.filter((proposal) => proposal.accountId !== null);
  const fromAllowList = writable.filter((proposal) => proposal.ownerSource === 'allow-list');
  console.log('');
  console.log(`New domains:            ${plan.proposals.length}`);
  console.log(`  owner from allow-list: ${fromAllowList.length}`);
  console.log(`  owner from --account:  ${writable.length - fromAllowList.length}`);
  console.log(`  no owner:              ${plan.proposals.length - writable.length}`);
  console.log(`Already sites:          ${plan.alreadySites.length}`);
  console.log(
    `Not domains (skipped):  ${plan.rejected.length}${
      plan.rejected.length > 0
        ? `, busiest: ${plan.rejected
            .slice(0, 8)
            .map((entry) => `${entry.value} (${entry.count.toLocaleString()})`)
            .join(', ')}`
        : ''
    }`,
  );
  console.log(
    `Allow-list groups matching no domain: ${plan.unmatchedGroups.length}${
      plan.unmatchedGroups.length > 0
        ? `, e.g. ${plan.unmatchedGroups
            .slice(0, 8)
            .map((entry) => entry.group)
            .join(', ')}`
        : ''
    }`,
  );

  if (missingOwners.length > 0) {
    console.log(`\n${missingOwnersMessage}`);
  }
  if (options.dryRun) {
    console.log('\nDry run: nothing written.');
  } else if (writable.length === 0) {
    console.log('\nNothing to write.');
  } else {
    const countSites = async (): Promise<number> =>
      Number(
        ((await db('sites').count({ total: '*' }).first()) as { total: number | string }).total,
      );
    const before = await countSites();
    // A domain registered by a request since the plan was read keeps its owner.
    await db('sites')
      .insert(
        writable.map((proposal) => ({ account_id: proposal.accountId, domain: proposal.domain })),
      )
      .onConflict('domain')
      .ignore();
    console.log(`\nCreated ${(await countSites()) - before} site(s).`);
  }

  await db.destroy();
}

async function runSiteAssign(
  context: CliContext,
  domainArgument: string,
  options: { account: string },
): Promise<void> {
  const { db } = context;
  const domain = parseDomain(domainArgument);
  const account = await findAccount(db, parseAccountRef(options.account));
  const site = await findSite(context, domain);

  if (!site) {
    await db('sites').insert({ account_id: account.id, domain });
    console.log(`Created ${domain} under account ${account.id} (${accountLabel(account)}).`);
  } else if (site.account_id === account.id) {
    console.log(`${domain} already belongs to account ${account.id}.`);
  } else {
    // Keys pinned to the site belong to the old owner; moving it would hand them the new one's site.
    const pinnedElsewhere = (await db('api_keys')
      .where({ site_id: site.id })
      .whereNot({ licence_id: account.id })
      .count({ total: '*' })
      .first()) as { total: number | string } | undefined;
    if (Number(pinnedElsewhere?.total ?? 0) > 0) {
      throw new Error(
        `${String(pinnedElsewhere?.total)} API key(s) of account ${site.account_id} are pinned to ${domain}. Unpin them first: ss3 api-key pin <id> --clear`,
      );
    }
    await db('sites').where({ id: site.id }).update({ account_id: account.id });
    console.log(
      `Moved ${domain} from account ${site.account_id} to account ${account.id} (${accountLabel(account)}).`,
    );
  }

  await db.destroy();
}

async function runSiteUpdate(
  context: CliContext,
  domainArgument: string,
  options: { title?: string; dev?: boolean; live?: boolean },
): Promise<void> {
  const { db } = context;
  const domain = parseDomain(domainArgument);
  const site = await findSite(context, domain);
  if (!site) {
    throw new Error(
      `No site ${domain}. Create it with: ss3 sites assign ${domain} --account <id|email>`,
    );
  }
  if (options.dev && options.live) {
    throw new Error('Give only one of --dev and --live.');
  }

  const columns: Record<string, unknown> = {};
  if (options.title !== undefined) {
    columns['title'] = options.title.trim() || null;
  }
  if (options.dev || options.live) {
    columns['is_dev'] = options.dev ? 1 : 0;
  }
  if (Object.keys(columns).length === 0) {
    throw new Error('Nothing to change. See: ss3 sites update --help');
  }

  await db('sites').where({ id: site.id }).update(columns);
  console.log(`Updated ${domain}: ${Object.keys(columns).join(', ')}`);
  await db.destroy();
}

export function registerSiteCommands(context: CliContext, program: Command): void {
  const sites = program.command('sites').alias('site').description('Manage sites (domains)');

  sites
    .command('list')
    .description('List sites and their accounts')
    .option('--account <account>', 'only this account (id or email)')
    .action(runSiteList.bind(null, context));

  sites
    .command('import')
    .description('Seed sites from ip_log, recent_messages and allow-list group names')
    .option('--account <account>', 'owner for domains no allow-list group claims (id or email)')
    .option('--days <days>', 'how far back to read ip_log (default 90)')
    .option('--dry-run', 'show what would be created, and write nothing')
    .option('--all', 'list every new domain, not just the busiest')
    .action(runSiteImport.bind(null, context));

  sites
    .command('assign <domain>')
    .description('Give a domain to an account, creating the site if needed')
    .requiredOption('--account <account>', 'the new owner (id or email)')
    .action(runSiteAssign.bind(null, context));

  sites
    .command('update <domain>')
    .description("Change a site's title, or mark it as a development site")
    .option('--title <title>', 'a label for reports')
    .option('--dev', 'a development site, left out of reports')
    .option('--live', 'a live site')
    .action(runSiteUpdate.bind(null, context));
}
