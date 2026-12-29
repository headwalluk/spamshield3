/**
 * parity/corpus.ts — the parity corpus: Spam Shield 2's recorded messages with the results it gave.
 *
 * It holds tokenised text, never the raw message, so it can't check the tokeniser or anything that reads
 * the raw body. See `docs/parity.md` (*What the recorded messages can't check*).
 */

import knex, { type Knex } from 'knex';
import type { DatabaseSettings } from '../config.js';
import { sharedKnexOptions } from '../db/knex-options.js';
import type { Logger } from '../logger.js';

/** Bumped whenever the record shape changes, so a stale fixture is detectable. */
export const CORPUS_SCHEMA_VERSION = 2;

/**
 * Classifiers whose recorded score is used on replay. Reputation depends on when it was asked for, and
 * the other two read the raw body, which wasn't recorded.
 */
export const STUBBED_CLASSIFIERS = ['sender-ip-reputation', 'url-scanner', 'regex-tester'] as const;

/**
 * ss2's note for the one `sanity-checker` branch that reads the raw body. Its
 * presence marks a row where the sanity-checker score is not fully derivable
 * from the stored input.
 */
const RAW_SENSITIVE_NOTE = 'Single word looks like gibberish';

/** ss2's `message.classification` — the aggregate oracle. */
export interface CorpusResult {
  score: number;
  description: string;
  isSpam: boolean;
  isHam: boolean;
  hamThreshold: number;
  spamThreshold: number;
}

/**
 * One classifier's recorded output. `score` is present on every classifier; the
 * remaining keys vary per classifier (matched phrases, found URLs, accumulators)
 * and are preserved verbatim so the harness can diff the breakdown, not just the
 * number.
 */
export interface CorpusClassifier {
  score: number;
  [key: string]: unknown;
}

export interface CorpusRecord {
  /** ss2 `recent_messages.id` — the stable handle for a divergence. */
  id: number;
  eventTime: string;

  /**
   * What the replay feeds to the scorer. The sender's address is left out on purpose: it is personal
   * data, and nothing in the replay needs it.
   */
  input: {
    callerHostName: string;
    /** Tokeniser output, NOT the raw submission — see the module header. */
    sanitisedWithoutSalutation: string;
    salutation: string;
    /** Recovered from the recorded sanity-checker result, not a stored column. */
    allSalutations: string[];
    fields: Record<string, string>;
  };

  /** What ss2 produced — the oracle ss3 must reproduce. */
  expected: {
    result: CorpusResult;
    classifiers: Record<string, CorpusClassifier>;
    notes: string[];
    isHam: boolean;
    isSpam: boolean;
  };

  replay: {
    /** Classifiers to inject rather than recompute for this row. */
    stubbedClassifiers: string[];
    /** True when `sanity-checker` hit its raw-body branch — assert loosely. */
    isRawSensitive: boolean;
  };
}

export interface Corpus {
  schemaVersion: number;
  exportedAt: string;
  source: {
    host: string;
    database: string;
    table: string;
    ss2Version: string;
    /** Span of the snapshot, so a re-export that moved is obvious. */
    firstEventTime: string | null;
    lastEventTime: string | null;
  };
  rowCount: number;
  stubbedClassifiers: string[];
  /** Limitations travel with the fixture — see the module header. */
  limitations: string[];
  records: CorpusRecord[];
}

const LIMITATIONS = [
  'message_body is ss2 source.sanitisedWithoutSalutation (tokeniser output), not the raw submission.',
  'The tokeniser cannot be replayed from this corpus — pin it separately.',
  'url-scanner and regex-tester read the raw body and must be injected, not recomputed.',
  'sender-ip-reputation is time-dependent and must be injected; verify it with synthetic ip_log fixtures.',
  'Rows flagged replay.isRawSensitive hit sanity-checker’s raw-body branch; its score is not fully derivable.',
  'Language-keyed lookups use the default language — ss2’s per-licence language was never useful.',
  'Sender IP and country are deliberately not exported — only the injected reputation classifier read them.',
  'Still personal data: message bodies and message_fields are real enquiries. Delete once parity is green.',
];

/** The `recent_messages` columns the export reads, as MariaDB returns them. */
interface Ss2Row {
  id: number;
  event_time: Date;
  caller_host_name: string;
  message_body: string;
  message_fields: string | null;
  classifiers: string | null;
  result: string | null;
  notes: string | null;
  salutation: string | null;
  is_ham: number;
  is_spam: number;
}

/** A read-only knex handle on the frozen ss2 clone. Caller destroys it. */
export function connectSs2(settings: DatabaseSettings, logger: Logger): Knex {
  const { host, port, database, user, password } = settings;
  if (!database || !user) {
    throw new Error(
      'ss2 database not configured — set SS2_DB_NAME, SS2_DB_USER and SS2_DB_PASSWORD in .env',
    );
  }
  return knex({
    client: 'mysql2',
    connection: { host, port, database, user, password },
    pool: { min: 0, max: 2 },
    ...sharedKnexOptions(logger),
  });
}

/** Parse a JSON text column, failing loudly with the row id for context. */
function parseJson<T>(value: string | null, column: string, id: number, fallback: T): T {
  if (value === null || value === '') return fallback;
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    throw new Error(
      `Row ${id}: ${column} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/**
 * ss2 coerced every field value to a string before scoring (`message-checker.js`
 * normalises null → '' and objects → JSON). The logged JSON is post-coercion, so
 * this only guards against a value that slipped through.
 */
function toStringFields(raw: Record<string, unknown>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    fields[name] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  return fields;
}

function toRecord(row: Ss2Row): CorpusRecord {
  const classifiers = parseJson<Record<string, CorpusClassifier>>(
    row.classifiers,
    'classifiers',
    row.id,
    {},
  );
  const notes = parseJson<string[]>(row.notes, 'notes', row.id, []);
  const result = parseJson<CorpusResult | null>(row.result, 'result', row.id, null);
  if (!result) throw new Error(`Row ${row.id}: missing result — cannot use as an oracle`);

  // ss2 never logged source.allSalutations, but sanity-checker copied it into
  // its own recorded output, so the stacked salutations are recoverable.
  const sanity = classifiers['sanity-checker'];
  const found = sanity?.['foundSalutations'];
  const allSalutations = Array.isArray(found) ? (found as string[]) : [];

  return {
    id: row.id,
    eventTime: row.event_time.toISOString(),
    input: {
      callerHostName: row.caller_host_name,
      sanitisedWithoutSalutation: row.message_body,
      salutation: row.salutation ?? '',
      allSalutations,
      fields: toStringFields(
        parseJson<Record<string, unknown>>(row.message_fields, 'message_fields', row.id, {}),
      ),
    },
    expected: {
      result,
      classifiers,
      notes,
      isHam: row.is_ham === 1,
      isSpam: row.is_spam === 1,
    },
    replay: {
      stubbedClassifiers: STUBBED_CLASSIFIERS.filter((slug) => slug in classifiers),
      isRawSensitive: notes.includes(RAW_SENSITIVE_NOTE),
    },
  };
}

export interface ExportOptions {
  /** Cap the row count — for a quick smoke export. Omit to take the lot. */
  limit?: number;
}

/** Read the frozen ss2 clone and build the corpus. Does not write to disk. */
export async function exportCorpus(
  db: Knex,
  source: Pick<DatabaseSettings, 'host' | 'database'>,
  options: ExportOptions = {},
): Promise<Corpus> {
  const query = db<Ss2Row>('recent_messages')
    .select(
      'id',
      'event_time',
      'caller_host_name',
      'message_body',
      'message_fields',
      'classifiers',
      'result',
      'notes',
      'salutation',
      'is_ham',
      'is_spam',
    )
    .orderBy('id', 'asc');

  if (options.limit !== undefined) query.limit(options.limit);

  const rows = await query;
  const records = rows.map(toRecord);

  return {
    schemaVersion: CORPUS_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    source: {
      host: source.host,
      database: source.database,
      table: 'recent_messages',
      ss2Version: '2.25.0',
      firstEventTime: records[0]?.eventTime ?? null,
      lastEventTime: records[records.length - 1]?.eventTime ?? null,
    },
    rowCount: records.length,
    stubbedClassifiers: [...STUBBED_CLASSIFIERS],
    limitations: LIMITATIONS,
    records,
  };
}

/** Per-classifier appearance and non-zero counts — what the corpus can gate. */
export function summariseCoverage(corpus: Corpus): Map<string, { rows: number; nonZero: number }> {
  const coverage = new Map<string, { rows: number; nonZero: number }>();
  for (const record of corpus.records) {
    for (const [slug, classifier] of Object.entries(record.expected.classifiers)) {
      const entry = coverage.get(slug) ?? { rows: 0, nonZero: 0 };
      entry.rows += 1;
      if (classifier.score !== 0) entry.nonZero += 1;
      coverage.set(slug, entry);
    }
  }
  return coverage;
}
