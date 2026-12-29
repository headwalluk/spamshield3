/**
 * ss3 messages — review recent submissions and act on the ones scored wrongly. See `docs/rules.md`.
 *
 * Rule edits made from `review` use the same functions as `ss3 bad-web-host` and `ss3 bad-phrase`.
 */

import { createInterface, type Interface } from 'node:readline/promises';
import { styleText } from 'node:util';
import type { Command } from 'commander';
import type { Knex } from 'knex';
import {
  DEFAULT_LIST_LIMIT,
  DEFAULT_SCAN_SIZE,
  DEFAULT_SCORE_CEILING,
  extractCandidateHosts,
  fetchOldestMessageId,
  fetchRecentMessage,
  fetchRecentMessages,
  selectForReview,
  type ReviewMessage,
} from '../../admin/recent-messages.js';
import { loadReviewState, saveReviewState, type ReviewState } from '../../admin/review-state.js';
import {
  DEFAULT_PHRASE_LANGUAGE,
  DEFAULT_PHRASE_SCORE,
  DEFAULT_WEB_HOST_SCORE,
  addBadPhrase,
  addBadWebHost,
  bodyContainsPhrase,
  canonicalPhrase,
  explainWebHost,
  findBadPhrases,
  normaliseFqdn,
  parseScore,
  setBadPhraseScore,
} from '../../admin/rules.js';
import { createBadWebHostsLookup } from '../../lookups/bad-web-hosts.js';
import { createCountriesLookup } from '../../lookups/countries.js';
import { RELOAD_MINUTES } from '../../lookups/index.js';
import { createGeoIpLookup } from '../../reputation/geoip.js';
import { createIpEventLogger, type IpEventLogger } from '../../reputation/events.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';
import { createLogger } from '../../logger.js';

/** The old admin page logged one spam event plus `LOG_AS_SPAM_COUNT` (5) more. */
const SET_SPAM_EVENT_COUNT = 6;

type Style = Parameters<typeof styleText>[0];

/** Colour only when writing to a terminal. */
function paint(style: Style, text: string): string {
  return process.stdout.isTTY ? styleText(style, text) : text;
}

function signed(score: number): string {
  const rounded = Number(score.toFixed(3));
  return `${rounded > 0 ? '+' : ''}${rounded}`;
}

function scoreColour(score: number): Style {
  let style: Style = 'yellow';
  if (score >= 0.5) {
    style = 'red';
  } else if (score < 0) {
    style = 'green';
  }
  return style;
}

function formatTime(eventTime: Date): string {
  return eventTime.toLocaleString('en-GB');
}

/** Word-wrap `text` to the terminal, indenting every line. */
function wrap(text: string, indent: string): string {
  const width = Math.max(40, (process.stdout.columns ?? 100) - indent.length);
  const lines: string[] = [];
  let line = '';

  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) {
    lines.push(line);
  }

  return lines.map((wrapped) => `${indent}${wrapped}`).join('\n');
}

/** Everything the review commands share for one invocation. */
interface Session {
  db: Knex;
  state: ReviewState;
  webHosts: ReturnType<typeof createBadWebHostsLookup>;
  eventLogger: IpEventLogger | null;
}

async function openSession(context: CliContext): Promise<Session> {
  const { db } = context;
  const webHosts = createBadWebHostsLookup(db);
  await webHosts.reload();
  return { db, state: loadReviewState(), webHosts, eventLogger: null };
}

/** The GeoIP readers are only opened when an IP event is actually logged. */
async function eventLoggerFor(context: CliContext, session: Session): Promise<IpEventLogger> {
  if (!session.eventLogger) {
    const countries = createCountriesLookup(session.db);
    await countries.reload();
    session.eventLogger = createIpEventLogger({
      db: session.db,
      geoip: createGeoIpLookup({
        countries,
        logger: createLogger({ level: context.config.logLevel, tag: 'geoip', stderrOnly: true }),
      }),
    });
  }
  return session.eventLogger;
}

/** The host candidates for a message, each with the rule that currently scores it. */
function describeHosts(session: Session, message: ReviewMessage): string[] {
  return extractCandidateHosts(message).map((host) => {
    const match = explainWebHost(session.webHosts.get(), host);
    let status = paint('dim', 'not listed');
    if (match && match.isPartial) {
      status = paint('red', `listed ${signed(match.score)} via partial rule ${match.rule}`);
    } else if (match) {
      status = paint('red', `listed ${signed(match.score)}`);
    }
    return `${host}  ${status}`;
  });
}

function formatCard(session: Session, message: ReviewMessage): string {
  const lines: string[] = [];
  const score = message.score;
  const heading = [
    paint('bold', `#${message.id}`),
    score === null
      ? paint('magenta', 'score unreadable')
      : paint(scoreColour(score), `${message.description} ${signed(score)}`),
    message.senderCountry ?? '??',
    paint('cyan', message.callerHost),
    formatTime(message.eventTime),
    message.timeToResultMs === null ? '' : paint('dim', `${message.timeToResultMs}ms`),
  ];
  lines.push(heading.filter(Boolean).join('  '));
  lines.push(`  IP        ${message.senderIp}`);

  const scored = message.classifierScores.filter((entry) => entry.score !== 0);
  if (scored.length > 0) {
    lines.push(
      `  Scores    ${scored.map((entry) => `${entry.slug} ${paint(scoreColour(entry.score), signed(entry.score))}`).join(' · ')}`,
    );
  }
  if (message.matchedObjects.length > 0) {
    lines.push(
      `  Matched   ${message.matchedObjects.map((entry) => `${entry.label} ${paint(scoreColour(entry.score), signed(entry.score))}`).join(' · ')}`,
    );
  }
  if (message.notes.length > 0) {
    lines.push(`  Notes     ${message.notes.join(' · ')}`);
  }
  for (const [name, value] of Object.entries(message.fields)) {
    const shown = value.length > 100 ? `${value.slice(0, 100)}…` : value;
    lines.push(`  ${paint('dim', `${name}:`)} ${shown}`);
  }

  const salutation = message.salutation ? `${paint('dim', `[${message.salutation}]`)} ` : '';
  lines.push(wrap(`${salutation}${message.body}`, '  │ '));

  const hosts = describeHosts(session, message);
  lines.push(
    hosts.length > 0
      ? hosts
          .map((host, index) => `  ${index === 0 ? 'Hosts' : '     '}     ${index + 1}) ${host}`)
          .join('\n')
      : `  Hosts     ${paint('dim', '(none found)')}`,
  );

  for (const problem of message.problems) {
    lines.push(paint('magenta', `  ⚠ ${problem}`));
  }

  return lines.join('\n');
}

interface FilterOptions {
  maxScore: string;
  minScore?: string;
  scan: string;
  limit: string;
  caller?: string;
  includeDismissed?: boolean;
}

function parseCount(name: string, text: string): number {
  const value = Number.parseInt(text, 10);
  if (Number.isNaN(value) || value < 1) {
    throw new Error(`--${name} must be a positive whole number, got "${text}"`);
  }
  return value;
}

async function listForReview(
  context: CliContext,
  session: Session,
  options: FilterOptions,
): Promise<ReviewMessage[]> {
  const messages = await fetchRecentMessages(session.db, parseCount('scan', options.scan));
  return selectForReview(messages, {
    scoreCeiling: parseScore(options.maxScore),
    scoreFloor: options.minScore === undefined ? undefined : parseScore(options.minScore),
    dismissed: session.state.dismissed,
    includeDismissed: options.includeDismissed ?? false,
    callerHost: options.caller,
    limit: parseCount('limit', options.limit),
  });
}

async function dismiss(
  context: CliContext,
  session: Session,
  messageIds: readonly number[],
): Promise<void> {
  for (const messageId of messageIds) {
    session.state.dismissed.add(messageId);
  }
  saveReviewState(session.state, await fetchOldestMessageId(session.db));
}

async function requireMessage(
  context: CliContext,
  session: Session,
  idText: string,
): Promise<ReviewMessage> {
  const messageId = Number.parseInt(idText, 10);
  const message = Number.isNaN(messageId) ? null : await fetchRecentMessage(session.db, messageId);
  if (!message) {
    throw new Error(`No recent_messages row with id "${idText}"`);
  }
  return message;
}

async function logSpam(
  context: CliContext,
  session: Session,
  message: ReviewMessage,
): Promise<void> {
  const eventLogger = await eventLoggerFor(context, session);
  for (let eventIndex = 0; eventIndex < SET_SPAM_EVENT_COUNT; eventIndex += 1) {
    await eventLogger.logIpEvent(message.senderIp, 'spam', { clientHostName: message.callerHost });
  }
  console.log(`Logged ${SET_SPAM_EVENT_COUNT} spam events against ${message.senderIp}`);
}

/** Delete the sender's `ip_log` history; returns false when there was nothing to delete. */
async function resetReputation(
  context: CliContext,
  session: Session,
  message: ReviewMessage,
  confirmWith: (question: string) => Promise<boolean>,
): Promise<boolean> {
  const counted = (await session
    .db('ip_log')
    .where('address', message.senderIp)
    .count({ total: '*' })
    .first()) as { total: number | string } | undefined;
  const rowCount = Number(counted?.total ?? 0);
  let wasReset = false;

  if (rowCount === 0) {
    console.log(`${message.senderIp} has no ip_log history`);
  } else if (
    await confirmWith(
      `Delete ${rowCount} ip_log row(s) for ${message.senderIp}? This is global and irreversible [y/N] `,
    )
  ) {
    const rowsDeleted = await session.db('ip_log').where('address', message.senderIp).delete();
    // Same audit line the API writes for POST /ip/:ip/reset.
    console.warn(
      `RESET ip_log for ${message.senderIp} by ss3 CLI (message #${message.id}) — ` +
        `${rowsDeleted} row(s) deleted at ${new Date().toISOString()}`,
    );
    wasReset = true;
  }

  return wasReset;
}

/** Ask a question; null when the terminal closes (Ctrl-D / Ctrl-C). */
async function ask(readline: Interface, question: string): Promise<string | null> {
  let answer: string | null = null;
  try {
    answer = (await readline.question(question)).trim();
  } catch (error) {
    // Closing the terminal rejects the pending question; that is a quit, not a fault.
    const code = (error as { code?: string }).code;
    if (code !== 'ABORT_ERR' && code !== 'ERR_USE_AFTER_CLOSE') {
      throw error;
    }
  }
  return answer;
}

async function confirmOn(readline: Interface, question: string): Promise<boolean> {
  const answer = (await ask(readline, question)) ?? '';
  return /^y(es)?$/i.test(answer);
}

function liveWithin(lookupName: string): string {
  return `live on each API worker within ${RELOAD_MINUTES[lookupName]} minutes`;
}

/** The `h` action: pick or type a host, then a score, and add it. */
async function reviewAddHost(
  context: CliContext,
  session: Session,
  readline: Interface,
  message: ReviewMessage,
  argument: string,
): Promise<void> {
  const candidates = extractCandidateHosts(message);
  let hostText = argument;

  if (!hostText) {
    const defaultHost = candidates.length > 0 ? '1' : '';
    hostText =
      (await ask(readline, `Host (number or name)${defaultHost ? ` [${defaultHost}]` : ''}: `)) ??
      '';
    hostText = hostText || defaultHost;
  }
  if (/^\d+$/.test(hostText)) {
    hostText = candidates[Number.parseInt(hostText, 10) - 1] ?? '';
  }
  if (!hostText) {
    console.log('No host chosen');
    return;
  }

  const fqdn = normaliseFqdn(hostText);
  const scoreText = (await ask(readline, `Score [${DEFAULT_WEB_HOST_SCORE}]: `)) ?? '';
  const score = scoreText ? parseScore(scoreText) : DEFAULT_WEB_HOST_SCORE;
  const canBePartial = await confirmOn(readline, `Also match subdomains of ${fqdn}? [y/N] `);

  await addBadWebHost(session.db, { fqdn, score, canBePartial, isPermanent: false });
  await session.webHosts.reload();
  console.log(
    paint(
      'green',
      `Added ${fqdn} to bad_web_hosts (${signed(score)}${canBePartial ? ', partial' : ''}) — ${liveWithin('bad-web-hosts')}`,
    ),
  );
}

/** The `p` action: add a phrase, or re-score it if it already exists. */
async function reviewPhrase(
  context: CliContext,
  session: Session,
  readline: Interface,
  message: ReviewMessage,
  argument: string,
): Promise<void> {
  const phrase = argument || ((await ask(readline, 'Phrase: ')) ?? '');
  const canonical = canonicalPhrase(phrase);
  if (!canonical) {
    console.log('No phrase given');
    return;
  }

  const fullBody = [message.salutation, message.body].filter(Boolean).join(' ');
  if (!bodyContainsPhrase(fullBody, canonical)) {
    console.log(paint('yellow', `Note: "${canonical}" does not occur in this message as stored`));
  }

  const existing = await findBadPhrases(session.db, phrase, DEFAULT_PHRASE_LANGUAGE);
  if (existing.length > 0) {
    const current = existing.map((row) => `"${row.phrase}" ${signed(row.score)}`).join(', ');
    const scoreText =
      (await ask(readline, `Already listed: ${current}. New score (blank keeps it): `)) ?? '';
    if (scoreText) {
      const score = parseScore(scoreText);
      await setBadPhraseScore(session.db, phrase, DEFAULT_PHRASE_LANGUAGE, score);
      console.log(
        paint(
          'green',
          `Re-scored "${canonical}" to ${signed(score)} — ${liveWithin('bad-phrases')}`,
        ),
      );
    }
  } else {
    const scoreText = (await ask(readline, `Score [${DEFAULT_PHRASE_SCORE}]: `)) ?? '';
    const score = scoreText ? parseScore(scoreText) : DEFAULT_PHRASE_SCORE;
    await addBadPhrase(session.db, { phrase, score, language: DEFAULT_PHRASE_LANGUAGE });
    console.log(
      paint('green', `Added "${canonical}" (${signed(score)}) — ${liveWithin('bad-phrases')}`),
    );
  }
}

const REVIEW_HELP = [
  '  h [host]     add a host to bad_web_hosts (number from the Hosts list, or a name)',
  '  p [phrase]   add a bad phrase, or re-score an existing one',
  '  s            set spam: log spam events against the sender IP, then dismiss',
  '  r            reset the sender IP reputation, then dismiss',
  '  d            dismiss and move on',
  '  Enter / n    next, without dismissing',
  '  q            quit',
].join('\n');

const REVIEW_PROMPT = `${paint('bold', '[h]ost [p]hrase [s]pam [r]eset [d]ismiss [n]ext [q]uit [?]')} > `;

/** Act on one message until the operator moves on; returns false to quit. */
async function reviewOne(
  context: CliContext,
  session: Session,
  readline: Interface,
  message: ReviewMessage,
): Promise<boolean> {
  let keepGoing = true;
  let onThisMessage = true;

  while (onThisMessage) {
    const line = await ask(readline, REVIEW_PROMPT);
    const [command = '', ...rest] = (line ?? 'q').split(/\s+/);
    const argument = rest.join(' ');

    try {
      switch (command.toLowerCase()) {
        case 'h':
          await reviewAddHost(context, session, readline, message, argument);
          break;
        case 'p':
          await reviewPhrase(context, session, readline, message, argument);
          break;
        case 's':
          await logSpam(context, session, message);
          await dismiss(context, session, [message.id]);
          onThisMessage = false;
          break;
        case 'r':
          if (
            await resetReputation(context, session, message, (question) =>
              confirmOn(readline, question),
            )
          ) {
            await dismiss(context, session, [message.id]);
            onThisMessage = false;
          }
          break;
        case 'd':
          await dismiss(context, session, [message.id]);
          onThisMessage = false;
          break;
        case '':
        case 'n':
          onThisMessage = false;
          break;
        case 'q':
          keepGoing = false;
          onThisMessage = false;
          break;
        default:
          console.log(REVIEW_HELP);
          break;
      }
    } catch (error) {
      // An action that fails (duplicate rule, bad score) leaves the operator on
      // the same message to try again; the reason is printed, never dropped.
      console.error(paint('red', `✗ ${(error as Error).message}`));
    }
  }

  return keepGoing;
}

async function runReview(context: CliContext, options: FilterOptions): Promise<void> {
  const { db } = context;
  const session = await openSession(context);
  const messages = await listForReview(context, session, options);
  const readline = createInterface({ input: process.stdin, output: process.stdout });

  try {
    if (messages.length === 0) {
      console.log('Nothing to review.');
    }

    let position = 0;
    let keepGoing = messages.length > 0;
    while (keepGoing && position < messages.length) {
      const message = messages[position]!;
      console.log(`\n${paint('dim', `── ${position + 1} of ${messages.length} ──`)}`);
      console.log(formatCard(session, message));
      keepGoing = await reviewOne(context, session, readline, message);
      position += 1;
    }

    if (keepGoing && messages.length > 0) {
      console.log('\nEnd of the list.');
    }
  } finally {
    readline.close();
    await db.destroy();
  }
}

async function runList(context: CliContext, options: FilterOptions): Promise<void> {
  const { db } = context;
  const session = await openSession(context);
  const messages = await listForReview(context, session, options);

  if (messages.length === 0) {
    console.log('Nothing to review.');
  } else {
    const bodyWidth = Math.max(30, (process.stdout.columns ?? 120) - 95);
    const table = new Table({ head: ['ID', 'Time', 'Score', 'Cc', 'Caller', 'IP', 'Body'] });
    for (const message of messages) {
      const body =
        message.body.length > bodyWidth ? `${message.body.slice(0, bodyWidth)}…` : message.body;
      table.push([
        message.id,
        formatTime(message.eventTime),
        message.score === null ? '?' : paint(scoreColour(message.score), signed(message.score)),
        message.senderCountry ?? '??',
        message.callerHost,
        message.senderIp,
        body,
      ]);
    }
    console.log(table.toString());
    console.log(`${messages.length} message(s). Step through them with: ss3 messages review`);
  }

  await db.destroy();
}

async function runShow(context: CliContext, idText: string): Promise<void> {
  const { db } = context;
  const session = await openSession(context);
  const message = await requireMessage(context, session, idText);
  const dismissed = session.state.dismissed.has(message.id) ? paint('dim', '  (dismissed)') : '';
  console.log(`${formatCard(session, message)}${dismissed}`);
  await db.destroy();
}

async function runDismiss(
  context: CliContext,
  idTexts: string[],
  options: FilterOptions & { allListed?: boolean },
): Promise<void> {
  const { db } = context;
  const session = await openSession(context);
  let messageIds: number[];

  if (options.allListed) {
    messageIds = (await listForReview(context, session, options)).map((message) => message.id);
  } else {
    messageIds = idTexts.map((idText) => {
      const messageId = Number.parseInt(idText, 10);
      if (Number.isNaN(messageId)) {
        throw new Error(`"${idText}" is not a message id`);
      }
      return messageId;
    });
  }

  if (messageIds.length === 0) {
    console.log('Nothing to dismiss. Give message ids, or --all-listed.');
  } else {
    await dismiss(context, session, messageIds);
    console.log(`Dismissed ${messageIds.length} message(s)`);
  }

  await db.destroy();
}

async function runSetSpam(context: CliContext, idText: string): Promise<void> {
  const { db } = context;
  const session = await openSession(context);
  const message = await requireMessage(context, session, idText);
  await logSpam(context, session, message);
  await dismiss(context, session, [message.id]);
  await db.destroy();
}

async function runResetReputation(
  context: CliContext,
  idText: string,
  options: { yes?: boolean },
): Promise<void> {
  const { db } = context;
  const session = await openSession(context);
  const message = await requireMessage(context, session, idText);
  const readline = createInterface({ input: process.stdin, output: process.stdout });

  try {
    const confirmWith = options.yes
      ? async () => true
      : (question: string) => confirmOn(readline, question);
    if (await resetReputation(context, session, message, confirmWith)) {
      await dismiss(context, session, [message.id]);
    }
  } finally {
    readline.close();
    await db.destroy();
  }
}

/** The list filters shared by `list`, `review` and `dismiss --all-listed`. */
function withFilters(command: Command): Command {
  return command
    .option(
      '--max-score <score>',
      'hide messages scoring at or above this (0 = no ceiling)',
      String(DEFAULT_SCORE_CEILING),
    )
    .option('--min-score <score>', 'hide messages scoring below this')
    .option('--scan <rows>', 'how many of the newest rows to consider', String(DEFAULT_SCAN_SIZE))
    .option('--limit <rows>', 'show at most this many', String(DEFAULT_LIST_LIMIT))
    .option('--caller <host>', 'only messages from this calling site')
    .option('--include-dismissed', 'include messages already dismissed');
}

export function registerMessageCommands(context: CliContext, program: Command): void {
  const messages = program
    .command('messages')
    .alias('msg')
    .description('Review recent messages and correct the rules that scored them');

  withFilters(messages.command('list').description('List messages awaiting review')).action(
    runList.bind(null, context),
  );

  withFilters(
    messages.command('review').description('Step through messages awaiting review, acting on each'),
  ).action(runReview.bind(null, context));

  messages
    .command('show <id>')
    .description('Show one message in full')
    .action(runShow.bind(null, context));

  withFilters(
    messages
      .command('dismiss [ids...]')
      .description('Mark messages as reviewed')
      .option('--all-listed', 'dismiss everything the filters would list'),
  ).action(runDismiss.bind(null, context));

  messages
    .command('set-spam <id>')
    .description(`Log ${SET_SPAM_EVENT_COUNT} spam events against the sender IP, and dismiss`)
    .action(runSetSpam.bind(null, context));

  messages
    .command('reset-reputation <id>')
    .description("Delete the sender IP's ip_log history (global), and dismiss")
    .option('-y, --yes', 'skip the confirmation prompt')
    .action(runResetReputation.bind(null, context));
}
