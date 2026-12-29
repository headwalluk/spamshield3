/**
 * db/housekeeping.ts — the retention purges behind `ss3 db clean`.
 *
 * Ported from ss2 `src/cli/housekeeping.js`. Same statements, same order, same
 * default windows; the windows come from `config.retainDays`.
 */

import type { Knex } from 'knex';
import { createScrubStore, scrubDueClassifications, type ScrubOutcome } from '../v3/retention.js';

export interface RetentionDays {
  messages: number;
  spam: number;
  networkAbuse: number;
  vulnProbes: number;
  failedLogins: number;
  hardBlocks: number;
  apiCallLog: number;
}

interface Purge {
  label: string;
  sql: string;
  bindings: number[];
}

/** The purges in ss2's order, with their windows bound as parameters. */
export function buildPurges(retain: RetentionDays): Purge[] {
  return [
    {
      label: 'Purge expired always-allow',
      sql: 'DELETE FROM ip_always_allow WHERE expires_when < NOW()',
      bindings: [],
    },
    {
      label: 'Purge old messages',
      sql: 'DELETE FROM recent_messages WHERE event_time < NOW() - INTERVAL ? DAY',
      bindings: [retain.messages],
    },
    {
      label: 'Purge old spam',
      sql: 'DELETE FROM ip_log WHERE event_time < NOW() - INTERVAL ? DAY AND is_spam > 0',
      bindings: [retain.spam],
    },
    {
      label: 'Purge old network abuse',
      sql: 'DELETE FROM ip_log WHERE event_time < NOW() - INTERVAL ? DAY AND is_abuse > 0',
      bindings: [retain.networkAbuse],
    },
    {
      label: 'Purge old vulnerability probes',
      sql: 'DELETE FROM ip_log WHERE event_time < NOW() - INTERVAL ? DAY AND is_vuln_probe > 0',
      bindings: [retain.vulnProbes],
    },
    {
      label: 'Purge old failed logins',
      sql: 'DELETE FROM ip_log WHERE event_time < NOW() - INTERVAL ? DAY AND is_failed_login > 0',
      bindings: [retain.failedLogins],
    },
    {
      label: 'Purge old hard blocks',
      sql: 'DELETE FROM ip_log WHERE event_time < NOW() - INTERVAL ? DAY AND is_hard_block > 0',
      bindings: [retain.hardBlocks],
    },
    {
      label: 'Purge old API call log',
      sql: 'DELETE FROM api_call_log WHERE call_time < NOW() - INTERVAL ? DAY',
      bindings: [retain.apiCallLog],
    },
  ];
}

export interface PurgeResult {
  label: string;
  affectedRows: number;
}

/** Run every purge in order and report the rows each removed. */
export async function cleanDatabase(
  db: Knex,
  retain: RetentionDays,
  log: (message: string) => void,
): Promise<PurgeResult[]> {
  const results: PurgeResult[] = [];

  for (const purge of buildPurges(retain)) {
    const [header] = (await db.raw(purge.sql, purge.bindings)) as [{ affectedRows?: number }];
    const affectedRows = typeof header.affectedRows === 'number' ? header.affectedRows : 0;
    log(`${purge.label}: ${affectedRows} row(s)`);
    results.push({ label: purge.label, affectedRows });
  }

  return results;
}

/** Everything `ss3 db clean` and the nightly job do: the purges, then the scrub. */
export async function runHousekeeping(
  db: Knex,
  settings: {
    retainDays: RetentionDays;
    classifications: { rawRetentionDays: number; hashSalt: string };
  },
  log: (message: string) => void,
  warn: (message: string) => void,
): Promise<void> {
  await cleanDatabase(db, settings.retainDays, log);
  await scrubClassifications(db, settings.classifications, log, warn);
}

/** Replace the personal data in classifications older than the raw-retention window. */
export async function scrubClassifications(
  db: Knex,
  retention: { rawRetentionDays: number; hashSalt: string },
  log: (message: string) => void,
  warn: (message: string) => void,
): Promise<ScrubOutcome> {
  const outcome = await scrubDueClassifications(createScrubStore(db), {
    retentionDays: retention.rawRetentionDays,
    salt: retention.hashSalt,
  });
  log(`Scrub classification inputs: ${outcome.scrubbed} row(s)`);
  if (outcome.rescrubbed > 0) {
    log(`Scrub classification detail again, under newer rules: ${outcome.rescrubbed} row(s)`);
  }
  if (outcome.unreadable > 0) {
    warn(
      `Scrub classification inputs: ${outcome.unreadable} row(s) held unreadable JSON and were replaced with a marker`,
    );
  }
  return outcome;
}
