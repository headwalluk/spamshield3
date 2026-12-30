/**
 * v3/routes/metrics.ts — `GET /v3/metrics`: daily event totals for the whole instance.
 *
 * See `docs/api-v3.md` (`GET /v3/metrics`). Counts only: no addresses, accounts or sites.
 */

import type { FastifyInstance } from 'fastify';
import { recordEnd } from '../../http/responder.js';
import type { MetricsStore } from '../../metrics/daily-events.js';
import { requireScope, v3Access, type V3Auth } from '../auth.js';
import { sendProblem } from '../problems.js';

const DEFAULT_DAY_COUNT = 30;
const MAX_DAY_COUNT = 400;

/** The totals change every couple of hours at most. */
const CACHE_CONTROL = 'private, max-age=3600';

/** The `days` parameter as a number, or null when it isn't a whole number in range. */
export function parseDayCount(value: unknown): number | null {
  let dayCount: number | null = null;
  if (value === undefined) {
    dayCount = DEFAULT_DAY_COUNT;
  } else if (typeof value === 'string' && /^[1-9]\d{0,2}$/.test(value)) {
    const parsed = Number(value);
    dayCount = parsed <= MAX_DAY_COUNT ? parsed : null;
  }
  return dayCount;
}

/** Register `GET /v3/metrics` on the /v3 plugin. */
export function registerMetricsRoute(
  v3: FastifyInstance,
  auth: V3Auth,
  metrics: MetricsStore,
): void {
  v3.get<{ Querystring: { days?: unknown } }>(
    '/metrics',
    v3Access(auth, requireScope('instance-metrics')),
    async (request, reply) => {
      const dayCount = parseDayCount(request.query.days);
      if (dayCount === null) {
        return sendProblem(request, reply, 'validation', {
          errors: [{ path: '/days', message: `must be a whole number from 1 to ${MAX_DAY_COUNT}` }],
        });
      }

      // Throws to the /v3 error handler, which answers 500.
      const days = await metrics.listFinishedDays(dayCount);
      void reply.header('cache-control', CACHE_CONTROL);
      return { timing: recordEnd(request.timing), days };
    },
  );
}
