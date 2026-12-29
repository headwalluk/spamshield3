/**
 * v3/routes/account.ts — `GET /v3/account`: the caller's account, quota, sites and key.
 *
 * See `docs/api-v3.md` (`GET /v3/account`).
 */

import type { FastifyInstance } from 'fastify';
import { recordEnd } from '../../http/responder.js';
import type { AttributionOutcome, SiteSummary } from '../../sites/attribution.js';
import { ANY_KEY, v3Access, type V3Auth } from '../auth.js';
import { isQuotaLimited, secondsUntilUtcMidnight } from '../quota.js';

/** The `caller.reason` vocabulary: why the request was, or was not, attributed to a site. */
export type CallerReason =
  | 'attributed'
  | 'pinned'
  | 'pin-missing'
  | 'no-caller'
  | 'not-a-domain'
  | 'not-registered'
  | 'site-limit'
  | 'owned-elsewhere'
  | 'not-checked';

const CALLER_REASONS: Readonly<Record<AttributionOutcome, CallerReason>> = {
  owned: 'attributed',
  registered: 'attributed',
  fleet: 'attributed',
  pinned: 'pinned',
  'pin-missing': 'pin-missing',
  'no-caller': 'no-caller',
  'no-domain': 'not-a-domain',
  'registration-off': 'not-registered',
  'site-limit': 'site-limit',
  'claimed-by-other': 'owned-elsewhere',
};

/** The `caller.reason` for an attribution outcome; `not-checked` when attribution didn't run. */
export function callerReasonFor(outcome: AttributionOutcome | null): CallerReason {
  return outcome === null ? 'not-checked' : CALLER_REASONS[outcome];
}

/** Register `GET /v3/account` on the /v3 plugin. */
export function registerAccountRoutes(v3: FastifyInstance, auth: V3Auth): void {
  v3.get('/account', v3Access(auth, ANY_KEY), async (request) => {
    const licence = request.licence;
    const key = request.v3Key;
    const isLimited = isQuotaLimited(licence);
    const site = request.site ? { id: request.site.id, domain: request.site.domain } : null;
    const sites: SiteSummary[] = auth.siteStore
      ? await auth.siteStore.listForAccount(licence.id)
      : [];

    return {
      timing: recordEnd(request.timing),
      account: {
        id: licence.id,
        title: key?.licenceTitle ?? null,
        isActive: licence.isActive,
        isAdmin: licence.isAdmin,
        quota: {
          isLimited,
          daily: licence.dailyQuota,
          usedToday: licence.callsMadeToday,
          remaining: isLimited ? Math.max(0, licence.callsRemaining) : null,
          resetsInSeconds: secondsUntilUtcMidnight(new Date()),
        },
        sites,
      },
      key: {
        id: key?.id ?? null,
        hint: key?.hint ?? null,
        scopes: [...(key?.scopes ?? [])],
        site: key?.pinnedSiteId ? site : null,
      },
      caller: {
        domain: licence.clientHostName || null,
        site,
        reason: callerReasonFor(request.attributionOutcome),
      },
    };
  });
}
