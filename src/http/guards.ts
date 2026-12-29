/**
 * http/guards.ts — who may call each legacy route.
 *
 * Each route names its tier, as `docs/api-legacy.md` lists them. `tests/http-auth.test.ts` checks the
 * whole mapping.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { failIfCantMakeCalls, failIfNoLicence, failIfNotAdmin } from './licence.js';

/** The four tiers. They are cumulative: Quota implies Valid, and Admin implies both. */
export const Tier = {
  /** No licence required at all. `GET /`, `GET /ping`. */
  Public: 'public',
  /** The key is parsed if present but never enforced. `GET /status`, `GET /message`. */
  Resolved: 'resolved',
  /** An active licence (or admin/magic). */
  Valid: 'valid',
  /** An active licence *and* calls remaining. */
  Quota: 'quota',
  /** `isAdmin || isMagic`. */
  Admin: 'admin',
} as const;

export type TierName = (typeof Tier)[keyof typeof Tier];

/** A guard returns false when it has already sent a response. */
type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<boolean>;

/**
 * The guards each tier runs, in order.
 *
 * Public and Resolved reject nothing. On a Resolved route the licence is still looked up, so the
 * handler can read it.
 */
const GUARDS_BY_TIER: Record<TierName, Guard[]> = {
  [Tier.Public]: [],
  [Tier.Resolved]: [],
  [Tier.Valid]: [failIfNoLicence],
  [Tier.Quota]: [failIfNoLicence, failIfCantMakeCalls],
  [Tier.Admin]: [failIfNoLicence, failIfCantMakeCalls, failIfNotAdmin],
};

type PreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/**
 * The route options for a tier: `{ preHandler }`, or `{}` for a tier that rejects nothing.
 * `exactOptionalPropertyTypes` refuses an explicit `preHandler: undefined`.
 */
export function tier(name: TierName): { preHandler?: PreHandler } {
  const guards = GUARDS_BY_TIER[name];

  if (guards.length === 0) {
    return {};
  }

  return {
    preHandler: async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      let outcome: FastifyReply | undefined;
      for (const guard of guards) {
        if (!(await guard(request, reply))) {
          // The guard has sent the response. Returning the reply tells Fastify
          // the lifecycle is finished and the handler must not run.
          outcome = reply;
          break;
        }
      }
      return outcome;
    },
  };
}

/** The tier a route runs at, for the mapping test to read back. */
export const ROUTE_TIERS: ReadonlyArray<{ method: string; path: string; tier: TierName }> = [
  { method: 'GET', path: '/', tier: Tier.Public },
  { method: 'GET', path: '/ping', tier: Tier.Public },

  { method: 'GET', path: '/status', tier: Tier.Resolved },
  { method: 'GET', path: '/message', tier: Tier.Resolved },

  { method: 'GET', path: '/status/bad-countries', tier: Tier.Valid },
  { method: 'GET', path: '/bad-field', tier: Tier.Valid },
  { method: 'GET', path: '/country', tier: Tier.Valid },
  { method: 'GET', path: '/message/classifier', tier: Tier.Valid },
  { method: 'GET', path: '/account', tier: Tier.Valid },
  { method: 'GET', path: '/ip/allow', tier: Tier.Valid },
  { method: 'GET', path: '/ip/allow/:groupName', tier: Tier.Valid },
  { method: 'POST', path: '/ip/allow', tier: Tier.Valid },
  { method: 'POST', path: '/ip/allow/:groupName', tier: Tier.Valid },

  { method: 'POST', path: '/ips', tier: Tier.Quota },
  { method: 'GET', path: '/ip/:ipAddress', tier: Tier.Quota },
  { method: 'POST', path: '/ip/:ipAddress', tier: Tier.Quota },
  { method: 'POST', path: '/message', tier: Tier.Quota },

  { method: 'POST', path: '/ip/:ipAddress/reset', tier: Tier.Admin },
  { method: 'GET', path: '/bad-networks', tier: Tier.Admin },
];
