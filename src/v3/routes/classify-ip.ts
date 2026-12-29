/**
 * v3/routes/classify-ip.ts — `POST /v3/classify/ip`, one address or a batch.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/ip`). A POST so the address stays out of access logs.
 * Each distinct address is metered, and a batch must fit in today's remaining calls; nothing is
 * stored.
 */

import type { FastifyInstance } from 'fastify';
import type { CallMeter } from '../../http/metering.js';
import { recordEnd } from '../../http/responder.js';
import type { ReputationEngine } from '../../reputation/engine.js';
import { requireMeteredScope, v3Access, type V3Auth } from '../auth.js';
import {
  IP_KIND,
  IP_PROFILE,
  IP_SPEC,
  ipProfileFromReputation,
  ipVerdictFor,
  type IpRequest,
} from '../classify/ip.js';
import { isKindEnabled } from '../kinds.js';
import { sendProblem } from '../problems.js';
import { secondsUntilUtcMidnight } from '../quota.js';
import { createV3ValidatorCompiler } from '../validation.js';

/** What `classify/ip` needs beyond auth. */
export interface ClassifyIpDependencies {
  reputation: ReputationEngine;
  meter: CallMeter;
  disabledKinds: readonly string[];
  engineVersion: string;
}

/** How long a client may cache a lookup. */
const CACHE_CONTROL = 'private, max-age=300';

/** Register `POST /v3/classify/ip` on the /v3 plugin. */
export function registerClassifyIpRoute(
  v3: FastifyInstance,
  auth: V3Auth,
  dependencies: ClassifyIpDependencies,
): void {
  v3.post<{ Body: IpRequest }>(
    `/classify/${IP_KIND}`,
    {
      ...v3Access(auth, requireMeteredScope('classify')),
      schema: { body: IP_SPEC.requestSchema },
      validatorCompiler: createV3ValidatorCompiler(),
      bodyLimit: IP_SPEC.bodyLimitBytes,
    },
    async (request, reply) => {
      if (!isKindEnabled(IP_KIND, dependencies.disabledKinds)) {
        return sendProblem(request, reply, 'kind-disabled', {
          detail: `This server does not classify "${IP_KIND}" at the moment.`,
        });
      }

      const body = request.body;
      if ((body.ip === undefined) === (body.ips === undefined)) {
        return sendProblem(request, reply, 'validation', {
          errors: [{ path: '/', message: 'must have exactly one of ip and ips' }],
        });
      }

      const licence = request.licence;
      const addresses = body.ip !== undefined ? [body.ip] : (body.ips ?? []);
      const distinct = [...new Set(addresses)];

      // The access guard only checks for one call left; a batch needs one per distinct address.
      const isQuotaExempt = licence.isAdmin || licence.isMagic || licence.isUnmetered;
      if (!isQuotaExempt && distinct.length > licence.callsRemaining) {
        void reply.header('Retry-After', String(secondsUntilUtcMidnight(new Date())));
        return sendProblem(request, reply, 'quota-exhausted', {
          detail: `This batch needs ${distinct.length} calls and ${Math.max(0, licence.callsRemaining)} are left today.`,
        });
      }

      // Throws to the /v3 error handler, which answers 500.
      const lookups = await Promise.all(
        distinct.map((address) =>
          dependencies.reputation.getIpAddressReputation(address, licence.id),
        ),
      );
      const byAddress = new Map(distinct.map((address, index) => [address, lookups[index]!]));

      for (let index = 0; index < distinct.length; index += 1) {
        // Fire and forget, as legacy: the caller has been answered either way.
        dependencies.meter.record(licence, 'ip-reputation').catch((error: unknown) => {
          request.logger.error('v3 call metering failed', { error, kind: IP_KIND });
        });
      }

      const results = addresses.map((address) => {
        const reputation = byAddress.get(address)!;
        const { verdict, reasons } = ipVerdictFor(reputation);
        return {
          classification: {
            id: null,
            kind: IP_KIND,
            reference: body.reference ?? null,
            verdict,
            score: null,
            thresholds: null,
            reasons,
            engine: { version: dependencies.engineVersion, profile: IP_PROFILE },
          },
          ip: ipProfileFromReputation(address, reputation),
        };
      });

      void reply.header('cache-control', CACHE_CONTROL);
      const timing = recordEnd(request.timing);
      return body.ip !== undefined
        ? { timing, ...results[0], notes: [] }
        : { timing, results, notes: [] };
    },
  );
}
