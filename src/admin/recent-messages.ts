/**
 * admin/recent-messages.ts — reads `recent_messages` for manual review.
 *
 * Lists the newest rows, leaving out high scores and those already dismissed: `docs/rules.md`.
 */

import type { Knex } from 'knex';

/** `recent_messages` as MariaDB returns it. */
export interface RecentMessageRow {
  id: number | string;
  sender_ip: string;
  caller_host_name: string;
  event_time: Date | string;
  message_body: string;
  is_ham: number | boolean;
  is_spam: number | boolean;
  message_fields: string | null;
  sender_country: string | null;
  classifiers: string | null;
  result: string | null;
  notes: string | null;
  salutation: string | null;
  time_to_result: number | string | null;
}

/** One matched rule inside a classifier's recorded output. */
export interface MatchedObject {
  label: string;
  score: number;
}

export interface ReviewMessage {
  id: number;
  eventTime: Date;
  senderIp: string;
  senderCountry: string | null;
  callerHost: string;
  isSpam: boolean;
  isHam: boolean;
  /** Null when `result` is missing or unreadable — see `problems`. */
  score: number | null;
  description: string;
  classifierScores: { slug: string; score: number }[];
  matchedObjects: MatchedObject[];
  notes: string[];
  fields: Record<string, string>;
  salutation: string | null;
  body: string;
  timeToResultMs: number | null;
  /** Columns that could not be decoded. Surfaced to the operator, never dropped. */
  problems: string[];
}

export const DEFAULT_SCORE_CEILING = 20;
export const DEFAULT_SCAN_SIZE = 100;
export const DEFAULT_LIST_LIMIT = 50;

/** Decode one JSON column, recording a problem instead of throwing. */
function decodeJson(column: string, value: string | null, problems: string[]): unknown {
  let decoded: unknown = null;

  if (value !== null && value !== '') {
    try {
      decoded = JSON.parse(value);
    } catch (error) {
      // ⚠ `result` is varchar(128) holding JSON, so a truncated value is a real
      // possibility, not a hypothetical.
      problems.push(`${column} is not valid JSON (${(error as Error).message})`);
    }
  }

  return decoded;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  const numeric = typeof value === 'string' ? Number(value) : value;
  return typeof numeric === 'number' && Number.isFinite(numeric) ? numeric : null;
}

/**
 * The matched rules a classifier recorded, flattened to label + score.
 *
 * Each classifier names its list and its label key differently, so they are
 * listed here rather than discovered.
 */
const MATCHED_OBJECT_KEYS: { list: string; label: string }[] = [
  { list: 'phrases', label: 'phrase' },
  { list: 'words', label: 'word' },
  { list: 'urls', label: 'url' },
  { list: 'addresses', label: 'address' },
  { list: 'regexes', label: 'name' },
  { list: 'badFields', label: 'value' },
];

function collectMatchedObjects(classifier: Record<string, unknown>): MatchedObject[] {
  const matched: MatchedObject[] = [];

  for (const { list, label } of MATCHED_OBJECT_KEYS) {
    const entries = classifier[list];
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries as unknown[]) {
      if (!isRecord(entry) || typeof entry[label] !== 'string') {
        continue;
      }
      matched.push({ label: entry[label], score: asNumber(entry['score']) ?? 0 });
    }
  }

  // The opening-phrase scanner records a single `phrase`, scored by the classifier itself.
  if (typeof classifier['phrase'] === 'string' && classifier['phrase'] !== '') {
    matched.push({ label: classifier['phrase'], score: asNumber(classifier['score']) ?? 0 });
  }

  return matched;
}

/** Decode a `recent_messages` row into the shape the review screens use. */
export function parseRecentMessage(row: RecentMessageRow): ReviewMessage {
  const problems: string[] = [];

  const result = decodeJson('result', row.result, problems);
  const classifiers = decodeJson('classifiers', row.classifiers, problems);
  const notes = decodeJson('notes', row.notes, problems);
  const fields = decodeJson('message_fields', row.message_fields, problems);

  const classifierScores: { slug: string; score: number }[] = [];
  const matchedObjects: MatchedObject[] = [];
  if (isRecord(classifiers)) {
    for (const [slug, classifier] of Object.entries(classifiers)) {
      if (!isRecord(classifier)) {
        continue;
      }
      classifierScores.push({ slug, score: asNumber(classifier['score']) ?? 0 });
      matchedObjects.push(...collectMatchedObjects(classifier));
    }
  }

  const stringFields: Record<string, string> = {};
  if (isRecord(fields)) {
    for (const [name, value] of Object.entries(fields)) {
      stringFields[name] = String(value);
    }
  }

  const score = isRecord(result) ? asNumber(result['score']) : null;
  if (row.result && isRecord(result) && score === null) {
    problems.push('result has no numeric score');
  }

  return {
    id: Number(row.id),
    eventTime: row.event_time instanceof Date ? row.event_time : new Date(row.event_time),
    senderIp: row.sender_ip.trim(),
    senderCountry: row.sender_country,
    callerHost: row.caller_host_name,
    isSpam: Boolean(Number(row.is_spam)),
    isHam: Boolean(Number(row.is_ham)),
    score,
    description:
      isRecord(result) && typeof result['description'] === 'string'
        ? result['description']
        : 'Unknown',
    classifierScores,
    matchedObjects,
    notes: Array.isArray(notes) ? notes.map(String) : [],
    fields: stringFields,
    salutation: row.salutation,
    body: row.message_body,
    timeToResultMs: asNumber(row.time_to_result),
    problems,
  };
}

/** The same loose "looks like an address" gate the email scanner uses. */
const EMAIL_PATTERN = /\S+@\S+\.\S+/;

/** A hostname, optionally behind a scheme and followed by a path or port. */
const HOST_PATTERN =
  /^(?:[a-z][a-z0-9+.-]*:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:[/?#]|$)/i;

/**
 * Hosts in a message that could go into `bad_web_hosts`, in discovery order.
 *
 * Email domains come from the fields (the stored body is tokenised, so its dots
 * are gone); URL hosts come from the url-scanner's recorded output, plus any
 * field whose whole value is a URL or bare domain, such as a "website" field.
 */
export function extractCandidateHosts(message: ReviewMessage): string[] {
  const hosts: string[] = [];
  const add = (host: string): void => {
    const normalised = host.trim().toLowerCase().replace(/\.$/, '');
    if (normalised && !hosts.includes(normalised)) {
      hosts.push(normalised);
    }
  };

  for (const value of Object.values(message.fields)) {
    const trimmed = value.trim();
    if (EMAIL_PATTERN.test(trimmed)) {
      // Everything after the first `@`, as the email scanner reads it.
      add(trimmed.slice(trimmed.indexOf('@') + 1));
      continue;
    }
    const hostMatch = HOST_PATTERN.exec(trimmed);
    if (hostMatch) {
      add(hostMatch[1]!);
    }
  }

  for (const matched of message.matchedObjects) {
    if (matched.label.includes('@')) {
      add(matched.label.slice(matched.label.indexOf('@') + 1));
    } else if (HOST_PATTERN.test(matched.label)) {
      add(HOST_PATTERN.exec(matched.label)![1]!);
    }
  }

  return hosts;
}

export interface ReviewFilter {
  /** Hide messages scoring at or above this. 0 disables the ceiling. */
  scoreCeiling: number;
  /** Hide messages scoring below this. */
  scoreFloor?: number | undefined;
  dismissed: ReadonlySet<number>;
  includeDismissed: boolean;
  callerHost?: string | undefined;
  limit: number;
}

/** Apply the review list rules to messages already ordered newest first. */
export function selectForReview(
  messages: readonly ReviewMessage[],
  filter: ReviewFilter,
): ReviewMessage[] {
  const callerHost = filter.callerHost?.toLowerCase();

  return messages
    .filter((message) => {
      // An unreadable score is kept: it is exactly the row a human should see.
      const score = message.score;
      const underCeiling =
        filter.scoreCeiling <= 0 || score === null || score < filter.scoreCeiling;
      const overFloor =
        filter.scoreFloor === undefined || score === null || score >= filter.scoreFloor;
      const notDismissed = filter.includeDismissed || !filter.dismissed.has(message.id);
      const callerMatches = !callerHost || message.callerHost.toLowerCase() === callerHost;
      return underCeiling && overFloor && notDismissed && callerMatches;
    })
    .slice(0, filter.limit);
}

/** The newest `scanSize` rows, newest first. */
export async function fetchRecentMessages(db: Knex, scanSize: number): Promise<ReviewMessage[]> {
  const rows = (await db('recent_messages')
    .select()
    .orderBy('event_time', 'desc')
    .orderBy('id', 'desc')
    .limit(scanSize)) as RecentMessageRow[];

  return rows.map(parseRecentMessage);
}

/** One row by id, or null. */
export async function fetchRecentMessage(
  db: Knex,
  messageId: number,
): Promise<ReviewMessage | null> {
  const row = (await db('recent_messages').where({ id: messageId }).first()) as
    RecentMessageRow | undefined;

  return row ? parseRecentMessage(row) : null;
}

/** The lowest id still in the table, so dismissals for purged rows can be pruned. */
export async function fetchOldestMessageId(db: Knex): Promise<number | null> {
  const row = (await db('recent_messages').min({ oldest: 'id' }).first()) as
    { oldest: number | string | null } | undefined;

  return row?.oldest === null || row?.oldest === undefined ? null : Number(row.oldest);
}
