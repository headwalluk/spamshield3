/** ss3 metrics — the daily totals behind `GET /v3/metrics`. See `docs/metrics.md`. */

import type { Command } from 'commander';
import { refreshDailyEvents } from '../../metrics/daily-events.js';
import type { CliContext } from '../context.js';

/** Bring the totals up to date, and say how many days were counted. */
export async function runMetricsRefresh(context: CliContext): Promise<void> {
  const dayCount = await refreshDailyEvents(context.db, context.config.retainDays);
  console.log(`Counted the events of ${dayCount} day(s)`);
}

/** Register `ss3 metrics`. */
export function registerMetricsCommands(context: CliContext, program: Command): void {
  const metrics = program.command('metrics').description('Daily activity totals');

  metrics
    .command('refresh')
    .description('Bring the daily event totals up to date (blocklist update does this too)')
    .action(async () => {
      try {
        await runMetricsRefresh(context);
      } finally {
        await context.db.destroy();
      }
    });
}
