/**
 * ss3 bad-web-host / bad-phrase / pattern-rule / blocked-email — edit the rules. See `docs/rules.md`.
 *
 * A `<host>` may be a URL or an email address; it is reduced to the host name.
 */

import type { Command } from 'commander';
import {
  DEFAULT_PHRASE_LANGUAGE,
  DEFAULT_PHRASE_SCORE,
  DEFAULT_WEB_HOST_SCORE,
  addBadPhrase,
  addBadWebHost,
  canonicalPhrase,
  explainWebHost,
  findBadPhrases,
  findBadWebHost,
  normaliseFqdn,
  parseScore,
  removeBadWebHost,
  setBadPhraseScore,
  setBadWebHostScore,
} from '../../admin/rules.js';
import {
  PATTERN_PURPOSES,
  PATTERN_TARGETS,
  addPatternRule,
  findPatternRule,
  listPatternRules,
  setPatternRuleEnabled,
  setPatternRuleScore,
  type PatternRuleRecord,
} from '../../admin/pattern-rules.js';
import {
  DEFAULT_BLOCKED_EMAIL_SCORE,
  addBlockedEmail,
  findBlockedEmail,
  listBlockedEmails,
  removeBlockedEmail,
  setBlockedEmailScore,
  type BlockedEmailRecord,
} from '../../admin/blocked-emails.js';
import { extractEmailAddresses } from '../../email/addresses.js';
import { createBadWebHostsLookup } from '../../lookups/bad-web-hosts.js';
import { createBlockedEmailsLookup } from '../../lookups/blocked-emails.js';
import { RELOAD_MINUTES } from '../../lookups/index.js';
import { createPatternRulesLookup } from '../../lookups/pattern-rules.js';
import type { PatternPurpose, PatternTarget } from '../../scoring/lookups.js';
import { matchingRules } from '../../scoring/registration.js';
import type { CliContext } from '../context.js';

function liveWithin(lookupName: string): string {
  return `Live on each API worker within ${RELOAD_MINUTES[lookupName]} minutes.`;
}

async function runHostShow(context: CliContext, hostText: string): Promise<void> {
  const { db } = context;
  const fqdn = normaliseFqdn(hostText);
  const webHosts = createBadWebHostsLookup(db);
  await webHosts.reload();

  const row = await findBadWebHost(db, fqdn);
  const match = explainWebHost(webHosts.get(), fqdn);

  if (row) {
    console.log(
      `${fqdn}: score ${row.score}, added ${new Date(row.added_when).toISOString().slice(0, 10)}` +
        `${row.can_be_partial ? ', matches subdomains' : ''}${row.is_permanent ? ', permanent' : ''}`,
    );
  } else if (match) {
    console.log(`${fqdn}: no rule of its own; scored ${match.score} by partial rule ${match.rule}`);
  } else {
    console.log(`${fqdn}: not listed`);
  }

  await db.destroy();
}

async function runHostAdd(
  context: CliContext,
  hostText: string,
  options: { score: string; partial?: boolean; permanent?: boolean },
): Promise<void> {
  const { db } = context;
  const fqdn = normaliseFqdn(hostText);
  const score = parseScore(options.score);

  await addBadWebHost(db, {
    fqdn,
    score,
    canBePartial: options.partial ?? false,
    isPermanent: options.permanent ?? false,
  });
  console.log(`Added ${fqdn} with score ${score}. ${liveWithin('bad-web-hosts')}`);

  await db.destroy();
}

async function runHostScore(
  context: CliContext,
  hostText: string,
  scoreText: string,
): Promise<void> {
  const { db } = context;
  const fqdn = normaliseFqdn(hostText);
  const score = parseScore(scoreText);

  const previous = await setBadWebHostScore(db, fqdn, score);
  console.log(`${fqdn}: ${previous} → ${score}. ${liveWithin('bad-web-hosts')}`);

  await db.destroy();
}

async function runHostRemove(context: CliContext, hostText: string): Promise<void> {
  const { db } = context;
  const fqdn = normaliseFqdn(hostText);

  await removeBadWebHost(db, fqdn);
  console.log(`Removed ${fqdn}. ${liveWithin('bad-web-hosts')}`);

  await db.destroy();
}

async function runPhraseShow(
  context: CliContext,
  phrase: string,
  options: { language: string },
): Promise<void> {
  const { db } = context;
  const rows = await findBadPhrases(db, phrase, options.language);

  console.log(`Canonical form: "${canonicalPhrase(phrase)}"`);
  if (rows.length === 0) {
    console.log('Not listed');
  }
  for (const row of rows) {
    console.log(`  #${row.id} "${row.phrase}" score ${row.score}`);
  }

  await db.destroy();
}

async function runPhraseAdd(
  context: CliContext,
  phrase: string,
  options: { score: string; language: string },
): Promise<void> {
  const { db } = context;
  const score = parseScore(options.score);

  await addBadPhrase(db, { phrase, score, language: options.language });
  console.log(
    `Added "${canonicalPhrase(phrase)}" with score ${score}. ${liveWithin('bad-phrases')}`,
  );

  await db.destroy();
}

async function runPhraseScore(
  context: CliContext,
  phrase: string,
  scoreText: string,
  options: { language: string },
): Promise<void> {
  const { db } = context;
  const score = parseScore(scoreText);

  const previous = await setBadPhraseScore(db, phrase, options.language, score);
  for (const row of previous) {
    console.log(`  #${row.id} "${row.phrase}": ${row.score} → ${score}`);
  }
  console.log(liveWithin('bad-phrases'));

  await db.destroy();
}

/** One line for a pattern rule. */
function describePatternRule(rule: PatternRuleRecord): string {
  const state = rule.isEnabled ? '' : ' (disabled)';
  return `${rule.slug}: ${rule.target} ${rule.purpose}, score ${rule.score}${state} — ${rule.description}`;
}

/** Run a pattern-rule command and always release the pool. */
async function withDatabase(context: CliContext, action: () => Promise<void>): Promise<void> {
  const { db } = context;
  try {
    await action();
  } finally {
    await db.destroy();
  }
}

async function runPatternList(context: CliContext): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    for (const rule of await listPatternRules(db)) {
      console.log(describePatternRule(rule));
    }
  });
}

async function runPatternShow(context: CliContext, slug: string): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const rule = await findPatternRule(db, slug);
    if (rule === undefined) {
      throw new Error(`No pattern rule named "${slug}"`);
    }
    console.log(describePatternRule(rule));
    console.log(`  pattern:  ${rule.pattern}`);
    console.log(`  match:    ${rule.examples.match.join(', ')}`);
    console.log(`  no match: ${rule.examples.noMatch.join(', ')}`);
  });
}

async function runPatternTest(
  context: CliContext,
  value: string,
  options: { target: string },
): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const lookup = createPatternRulesLookup(db);
    await lookup.reload();
    const matches = matchingRules(lookup.getRules(options.target as PatternTarget), value);
    if (matches.length === 0) {
      console.log(`"${value}" matches no enabled ${options.target} rule`);
    }
    for (const rule of matches) {
      console.log(`  ${rule.slug}: ${rule.purpose}, score ${rule.score}`);
    }
  });
}

async function runPatternAdd(
  context: CliContext,
  slug: string,
  options: {
    target: string;
    purpose: string;
    pattern: string;
    score: string;
    description: string;
    match: string[];
    miss: string[];
  },
): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    await addPatternRule(db, {
      slug,
      target: options.target as PatternTarget,
      purpose: options.purpose as PatternPurpose,
      pattern: options.pattern,
      score: parseScore(options.score),
      description: options.description,
      examples: { match: options.match, noMatch: options.miss },
    });
    console.log(`Added ${slug}. ${liveWithin('pattern-rules')}`);
  });
}

async function runPatternScore(
  context: CliContext,
  slug: string,
  scoreText: string,
): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const score = parseScore(scoreText);
    const previous = await setPatternRuleScore(db, slug, score);
    console.log(`${slug}: ${previous} → ${score}. ${liveWithin('pattern-rules')}`);
  });
}

async function runPatternEnabled(
  context: CliContext,
  slug: string,
  isEnabled: boolean,
): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    await setPatternRuleEnabled(db, slug, isEnabled);
    console.log(`${slug} ${isEnabled ? 'enabled' : 'disabled'}. ${liveWithin('pattern-rules')}`);
  });
}

function describeBlockedEmail(block: BlockedEmailRecord): string {
  const added = block.createdAt.toISOString().slice(0, 10);
  return `${block.address}: score ${block.score}, added ${added}${block.note ? ` — ${block.note}` : ''}`;
}

async function runBlockedList(context: CliContext, options: { search?: string }): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const blocks = await listBlockedEmails(db, options.search);
    if (blocks.length === 0) {
      console.log('No blocked email addresses');
    }
    for (const block of blocks) {
      console.log(describeBlockedEmail(block));
    }
  });
}

async function runBlockedShow(context: CliContext, address: string): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const block = await findBlockedEmail(db, address);
    console.log(block === undefined ? `${address}: not blocked` : describeBlockedEmail(block));
  });
}

async function runBlockedTest(context: CliContext, text: string): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const lookup = createBlockedEmailsLookup(db);
    await lookup.reload();
    const addresses = extractEmailAddresses(text);
    if (addresses.length === 0) {
      console.log('No email addresses found');
    }
    for (const address of addresses) {
      const score = lookup.getScore(address);
      console.log(
        `  ${address}: ${score === undefined ? 'not blocked' : `blocked, score ${score}`}`,
      );
    }
  });
}

async function runBlockedAdd(
  context: CliContext,
  address: string,
  options: { score: string; note?: string },
): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const score = parseScore(options.score);
    const stored = await addBlockedEmail(db, address, {
      score,
      ...(options.note !== undefined ? { note: options.note } : {}),
    });
    console.log(`Blocked ${stored} with score ${score}. ${liveWithin('blocked-emails')}`);
  });
}

async function runBlockedScore(
  context: CliContext,
  address: string,
  scoreText: string,
): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const score = parseScore(scoreText);
    const previous = await setBlockedEmailScore(db, address, score);
    console.log(`${address}: ${previous} → ${score}. ${liveWithin('blocked-emails')}`);
  });
}

async function runBlockedRemove(context: CliContext, address: string): Promise<void> {
  const { db } = context;
  await withDatabase(context, async () => {
    const removed = await removeBlockedEmail(db, address);
    console.log(`Unblocked ${removed}. ${liveWithin('blocked-emails')}`);
  });
}

export function registerRuleCommands(context: CliContext, program: Command): void {
  const webHost = program.command('bad-web-host').alias('host').description('Manage bad_web_hosts');

  webHost
    .command('show <host>')
    .description('Show how a host is scored')
    .action(runHostShow.bind(null, context));

  webHost
    .command('add <host>')
    .description('Add a host')
    .option('--score <score>', 'rule score', String(DEFAULT_WEB_HOST_SCORE))
    .option('--partial', 'also match every subdomain')
    .option('--permanent', 'flag the rule as permanent')
    .action(runHostAdd.bind(null, context));

  webHost
    .command('score <host> <score>')
    .description("Change a host's score")
    .action(runHostScore.bind(null, context));

  webHost
    .command('remove <host>')
    .description('Delete a host rule')
    .action(runHostRemove.bind(null, context));

  const phrase = program.command('bad-phrase').alias('phrase').description('Manage bad_phrases');

  phrase
    .command('show <phrase>')
    .description('Show the canonical form and any rows that match it')
    .option('--language <code>', 'rule language', DEFAULT_PHRASE_LANGUAGE)
    .action(runPhraseShow.bind(null, context));

  phrase
    .command('add <phrase>')
    .description('Add a phrase')
    .option('--score <score>', 'rule score', String(DEFAULT_PHRASE_SCORE))
    .option('--language <code>', 'rule language', DEFAULT_PHRASE_LANGUAGE)
    .action(runPhraseAdd.bind(null, context));

  phrase
    .command('score <phrase> <score>')
    .description("Change a phrase's score (every row with the same canonical form)")
    .option('--language <code>', 'rule language', DEFAULT_PHRASE_LANGUAGE)
    .action(runPhraseScore.bind(null, context));

  const pattern = program
    .command('pattern-rule')
    .alias('pattern')
    .description('Manage pattern_rules, the registration email and username rules');

  pattern.command('list').description('List every rule').action(runPatternList.bind(null, context));

  pattern
    .command('show <slug>')
    .description('Show a rule and its examples')
    .action(runPatternShow.bind(null, context));

  pattern
    .command('test <value>')
    .description('Show which enabled rules a value matches')
    .option('--target <target>', PATTERN_TARGETS.join(' | '), 'email')
    .action(runPatternTest.bind(null, context));

  pattern
    .command('add <slug>')
    .description('Add a rule; refused unless it compiles and passes its own examples')
    .requiredOption('--target <target>', PATTERN_TARGETS.join(' | '))
    .requiredOption('--purpose <purpose>', PATTERN_PURPOSES.join(' | '))
    .requiredOption('--pattern <regex>', 'tested against the trimmed, lower-cased value')
    .requiredOption('--score <score>', 'rule score')
    .requiredOption('--description <text>', 'what the rule catches')
    .requiredOption('--match <values...>', 'values the rule must match')
    .requiredOption('--miss <values...>', 'values the rule must not match')
    .action(runPatternAdd.bind(null, context));

  pattern
    .command('score <slug> <score>')
    .description("Change a rule's score")
    .action(runPatternScore.bind(null, context));

  pattern
    .command('enable <slug>')
    .description('Switch a rule on')
    .action((slug: string) => runPatternEnabled(context, slug, true));

  pattern
    .command('disable <slug>')
    .description('Switch a rule off')
    .action((slug: string) => runPatternEnabled(context, slug, false));

  const blocked = program
    .command('blocked-email')
    .alias('blocked-emails')
    .description('Manage blocked_emails, addresses scored as spam on every v3 kind');

  blocked
    .command('list')
    .description('List every blocked address, newest first')
    .option('--search <text>', 'only addresses containing this text')
    .action(runBlockedList.bind(null, context));

  blocked
    .command('show <address>')
    .description('Show the block for an address, in any spelling')
    .action(runBlockedShow.bind(null, context));

  blocked
    .command('test <text>')
    .description('Show the addresses found in some text and which are blocked')
    .action(runBlockedTest.bind(null, context));

  blocked
    .command('add <address>')
    .description('Block an address; it is stored normalised')
    .option(
      '--score <score>',
      'score added when the address is found',
      String(DEFAULT_BLOCKED_EMAIL_SCORE),
    )
    .option('--note <text>', 'why it is blocked')
    .action(runBlockedAdd.bind(null, context));

  blocked
    .command('score <address> <score>')
    .description("Change a block's score")
    .action(runBlockedScore.bind(null, context));

  blocked
    .command('remove <address>')
    .description('Unblock an address')
    .action(runBlockedRemove.bind(null, context));
}
