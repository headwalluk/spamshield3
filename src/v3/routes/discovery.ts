/**
 * v3/routes/discovery.ts — `GET /v3/capabilities` and `GET /v3/kinds/{kind}`, both public.
 *
 * See `docs/api-v3.md` (`GET /v3/capabilities`).
 */

import type { FastifyInstance } from 'fastify';
import { recordEnd } from '../../http/responder.js';
import { PUBLIC, v3Access, type V3Auth } from '../auth.js';
import { findKindSpec, isKindEnabled, type KindSpec } from '../kinds.js';
import { sendProblem } from '../problems.js';

/** Capabilities change only on a reload, and hold nothing per caller. */
const CAPABILITIES_CACHE_CONTROL = 'public, max-age=3600';

/** What this build can do beyond the kinds. Each switches on as its milestone lands. */
export const V3_FEATURES = {
  feedback: false,
  events: [] as string[],
  explain: false,
  allowList: false,
  metrics: false,
};

/** What this build cannot do yet, so clients don't assume coverage. */
export const V3_LIMITS = {
  ipv6BadNetworkMatching: false,
  ipv6Aggregation: null,
};

export interface DiscoveryOptions {
  auth: V3Auth;
  serverName: string;
  serverVersion: string;
  instanceName: string;
  keySignupUrl: string;
  disabledKinds: readonly string[];
  kindSpecs: readonly KindSpec[];
}

/** Register the two discovery routes on the /v3 plugin. */
export function registerDiscoveryRoutes(v3: FastifyInstance, options: DiscoveryOptions): void {
  v3.get('/capabilities', v3Access(options.auth, PUBLIC), async (request, reply) => {
    void reply.header('cache-control', CAPABILITIES_CACHE_CONTROL);
    return {
      timing: recordEnd(request.timing),
      server: {
        name: options.serverName,
        version: options.serverVersion,
        ...(options.instanceName ? { instance: options.instanceName } : {}),
      },
      api: { version: '3', deprecatedPrefixes: [] },
      auth: {
        schemes: ['bearer'],
        ...(options.keySignupUrl ? { keyUrl: options.keySignupUrl } : {}),
      },
      kinds: options.kindSpecs.map((spec) => ({
        kind: spec.kind,
        specVersion: spec.specVersion,
        enabled: isKindEnabled(spec.kind, options.disabledKinds),
      })),
      features: V3_FEATURES,
      limits: V3_LIMITS,
    };
  });

  v3.get<{ Params: { kind: string } }>(
    '/kinds/:kind',
    v3Access(options.auth, PUBLIC),
    async (request, reply) => {
      const spec = findKindSpec(request.params.kind, options.kindSpecs);
      if (!spec) {
        return sendProblem(request, reply, 'not-found', {
          detail: `This server does not classify "${request.params.kind}". See /v3/capabilities.`,
        });
      }
      return {
        timing: recordEnd(request.timing),
        enabled: isKindEnabled(spec.kind, options.disabledKinds),
        ...spec,
      };
    },
  );
}
