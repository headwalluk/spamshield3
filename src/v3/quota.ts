/**
 * v3/quota.ts — the daily quota as `RateLimit-*` headers and 429s.
 *
 * See `docs/api-v3.md` (*Quota*). The quota resets at UTC midnight, as legacy's does.
 */

import type { Licence } from '../http/licence.js';

const SECONDS_PER_DAY = 86_400;

/** Seconds from `now` until the next UTC midnight, at least 1. */
export function secondsUntilUtcMidnight(now: Date): number {
  const secondsIntoDay = Math.floor((now.getTime() / 1000) % SECONDS_PER_DAY);
  return Math.max(1, SECONDS_PER_DAY - secondsIntoDay);
}

/** Whether a licence is subject to the daily quota at all. */
export function isQuotaLimited(licence: Licence): boolean {
  return licence.id > 0 && !licence.isUnmetered && !licence.isAdmin && !licence.isMagic;
}

/** The `RateLimit-*` headers for a licence, as of the start of the request; empty if unlimited. */
export function rateLimitHeaders(licence: Licence, now: Date): Record<string, string> {
  let headers: Record<string, string> = {};
  if (isQuotaLimited(licence)) {
    headers = {
      'RateLimit-Limit': String(licence.dailyQuota),
      'RateLimit-Remaining': String(Math.max(0, licence.callsRemaining)),
      'RateLimit-Reset': String(secondsUntilUtcMidnight(now)),
    };
  }
  return headers;
}
