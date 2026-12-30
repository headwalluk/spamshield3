/**
 * metrics/daily-events.ts — the daily event totals behind `GET /v3/metrics`.
 *
 * See `docs/metrics.md`. Days are the database's own, as `ip_log.event_time` is.
 */

import type { Knex } from 'knex';
import type { RetentionDays } from '../db/housekeeping.js';

const TOTALS_TABLE = 'daily_event_totals';

/** The columns that hold a count. */
const COUNT_COLUMNS = ['spam', 'failed_logins', 'vuln_probes', 'network_abuse'] as const;

/** One day's totals, as stored. `event_date` is `YYYY-MM-DD`. */
export type DailyTotalsRow = { event_date: string } & Record<
  (typeof COUNT_COLUMNS)[number],
  number
>;

/** One day's totals, as `GET /v3/metrics` returns them. */
export interface DailyEvents {
  date: string;
  events: {
    spam: number;
    failedLogins: number;
    vulnerabilityProbes: number;
    networkAbuse: number;
  };
}

/** Where `GET /v3/metrics` reads from. */
export interface MetricsStore {
  /** Up to `dayCount` of the latest finished days, oldest first. */
  listFinishedDays(dayCount: number): Promise<DailyEvents[]>;
}

/** The `YYYY-MM-DD` date a number of days after another. */
export function addDays(date: string, dayCount: number): string {
  const moved = new Date(`${date}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + dayCount);
  return moved.toISOString().slice(0, 10);
}

/**
 * The first day a refresh should count: the latest one stored, which may have been unfinished.
 *
 * It never goes back past the oldest day that no purge has touched.
 */
export function firstDayToCount(
  today: string,
  latestStored: string | null,
  retain: RetentionDays,
): string {
  const shortestRetention = Math.min(
    retain.spam,
    retain.failedLogins,
    retain.vulnProbes,
    retain.networkAbuse,
  );
  const oldestWholeDay = addDays(today, 1 - shortestRetention);
  return latestStored !== null && latestStored > oldestWholeDay ? latestStored : oldestWholeDay;
}

/** A row for every day from `firstDay` to `lastDay`, with zeros where nothing was counted. */
export function fillDays(
  firstDay: string,
  lastDay: string,
  counted: readonly DailyTotalsRow[],
): DailyTotalsRow[] {
  const byDate = new Map(counted.map((row) => [row.event_date, row]));
  const rows: DailyTotalsRow[] = [];
  for (let date = firstDay; date <= lastDay; date = addDays(date, 1)) {
    const row = byDate.get(date);
    rows.push({
      event_date: date,
      spam: Number(row?.spam ?? 0),
      failed_logins: Number(row?.failed_logins ?? 0),
      vuln_probes: Number(row?.vuln_probes ?? 0),
      network_abuse: Number(row?.network_abuse ?? 0),
    });
  }
  return rows;
}

/** Bring the totals up to date from `ip_log`, and return how many days were counted. */
export async function refreshDailyEvents(db: Knex, retain: RetentionDays): Promise<number> {
  const position = (await db(TOTALS_TABLE).first(
    db.raw("DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS today"),
    db.raw("DATE_FORMAT(MAX(event_date), '%Y-%m-%d') AS latest"),
  )) as { today: string; latest: string | null };
  const firstDay = firstDayToCount(position.today, position.latest, retain);

  // Grouped by `event_time`: a SpamShield 2 database's `event_date` has another type.
  const counted = (await db('ip_log')
    .where('event_time', '>=', firstDay)
    .select(
      db.raw("DATE_FORMAT(event_time, '%Y-%m-%d') AS event_date"),
      db.raw('SUM(is_spam > 0) AS spam'),
      db.raw('SUM(is_failed_login > 0) AS failed_logins'),
      db.raw('SUM(is_vuln_probe > 0) AS vuln_probes'),
      db.raw('SUM(is_abuse > 0) AS network_abuse'),
    )
    .groupByRaw('1')) as DailyTotalsRow[];

  // A reset or purge deletes events, so a day keeps the highest count it has had.
  const rows = fillDays(firstDay, position.today, counted);
  await db(TOTALS_TABLE)
    .insert(rows)
    .onConflict('event_date')
    .merge(
      Object.fromEntries(
        COUNT_COLUMNS.map((column) => [
          column,
          db.raw('GREATEST(??, VALUES(??))', [column, column]),
        ]),
      ),
    );
  return rows.length;
}

/** The production `MetricsStore`, on knex. */
export function createMetricsStore(db: Knex): MetricsStore {
  return {
    listFinishedDays: async (dayCount) => {
      const rows = (await db(TOTALS_TABLE)
        .select(db.raw("DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date"), ...COUNT_COLUMNS)
        .orderBy(`${TOTALS_TABLE}.event_date`, 'desc')
        // The latest day stored may still be filling up, so it is skipped.
        .offset(1)
        .limit(dayCount)) as DailyTotalsRow[];

      return rows.reverse().map((row) => ({
        date: row.event_date,
        events: {
          spam: row.spam,
          failedLogins: row.failed_logins,
          vulnerabilityProbes: row.vuln_probes,
          networkAbuse: row.network_abuse,
        },
      }));
    },
  };
}
