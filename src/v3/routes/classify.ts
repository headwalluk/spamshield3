/**
 * v3/routes/classify.ts — `POST /v3/classify/{kind}` for every kind that scores an object.
 *
 * See `docs/api-v3.md` (*Routes*). Each kind turns its request into a `KindResult`; this adds the
 * envelope, metering, the stored classification and the spam event, once for all of them.
 */

import type { FastifyInstance } from 'fastify';
import { isPublicAddress } from '../../auth/networks.js';
import type { CallMeter } from '../../http/metering.js';
import { recordEnd } from '../../http/responder.js';
import type { ReputationEngine } from '../../reputation/engine.js';
import type { IpEventLogger } from '../../reputation/events.js';
import type { Lookups } from '../../scoring/lookups.js';
import type { ClassifierRegistry } from '../../scoring/message-checker.js';
import { requireMeteredScope, v3Access, type V3Auth } from '../auth.js';
import type { ClassificationStore } from '../classifications.js';
import type { KindHandler } from '../classify/handler.js';
import {
  passwordKeyNote,
  withoutPasswordKeys,
  withoutPasswordText,
} from '../classify/password-keys.js';
import { isKindEnabled } from '../kinds.js';
import { sendProblem } from '../problems.js';
import { generateUlid } from '../ulid.js';
import { createV3ValidatorCompiler } from '../validation.js';

/** What the classify routes need beyond auth. */
export interface ClassifyDependencies {
  handlers: readonly KindHandler[];
  classifiers: ClassifierRegistry;
  lookups: Lookups;
  /** The client lookups `registration` makes; null leaves that kind answering 500. */
  reputation: ReputationEngine | null;
  meter: CallMeter;
  eventLogger: IpEventLogger;
  classificationStore: ClassificationStore;
  disabledKinds: readonly string[];
  engineVersion: string;
}

/** Register one route per kind handler on the /v3 plugin. */
export function registerClassifyRoutes(
  v3: FastifyInstance,
  auth: V3Auth,
  dependencies: ClassifyDependencies,
): void {
  const validatorCompiler = createV3ValidatorCompiler();

  for (const handler of dependencies.handlers) {
    const kind = handler.spec.kind;

    v3.post<{ Body: { reference?: string } }>(
      `/classify/${kind}`,
      {
        ...v3Access(auth, requireMeteredScope('classify')),
        schema: { body: handler.spec.requestSchema },
        validatorCompiler,
        bodyLimit: handler.spec.bodyLimitBytes,
      },
      async (request, reply) => {
        if (!isKindEnabled(kind, dependencies.disabledKinds)) {
          return sendProblem(request, reply, 'kind-disabled', {
            detail: `This server does not classify "${kind}" at the moment.`,
          });
        }

        const body = request.body;
        const licence = request.licence;
        const result = await handler.classify(body, {
          licence,
          classifiers: dependencies.classifiers,
          lookups: dependencies.lookups,
          reputation: dependencies.reputation,
        });
        const { value: storableInput, droppedPaths } = withoutPasswordKeys(body);

        if (result.scoringDefects.length > 0) {
          request.logger.error('non-finite classifier score', {
            kind,
            defects: result.scoringDefects,
          });
        }

        // Fire and forget, as legacy: the caller has been scored either way.
        dependencies.meter.record(licence, handler.callType).catch((error: unknown) => {
          request.logger.error('v3 call metering failed', { error, kind });
        });

        // Never for private, loopback or trusted-provider addresses.
        const spamEvent = handler.spec.spamEvent;
        if (
          result.verdict === 'spam' &&
          spamEvent !== null &&
          result.clientIp !== null &&
          isPublicAddress(result.clientIp) &&
          !result.isTrustedClient
        ) {
          try {
            await dependencies.eventLogger.logIpEvent(result.clientIp, spamEvent, licence);
          } catch (error) {
            request.logger.error('v3 spam event failed', { error, kind });
          }
        }

        const id = generateUlid(request.timing.start);
        dependencies.classificationStore
          .save({
            id: id.bytes,
            kind,
            licenceId: licence.id,
            apiKeyId: licence.apiKeyId ?? 0,
            siteId: request.site?.id ?? null,
            createdAt: request.timing.start,
            verdict: result.verdict,
            score: result.score,
            profile: handler.profile,
            clientIp: result.clientIp,
            reference: body.reference ?? null,
            input: storableInput,
            detail: withoutPasswordText(result.detail, body),
            storeInputs: licence.storeInputs,
          })
          .catch((error: unknown) => {
            request.logger.error('v3 classification save failed', {
              error,
              kind,
              classificationId: id.text,
            });
          });

        return {
          timing: recordEnd(request.timing),
          classification: {
            id: id.text,
            kind,
            reference: body.reference ?? null,
            verdict: result.verdict,
            score: result.score,
            thresholds: result.thresholds,
            reasons: result.reasons,
            engine: { version: dependencies.engineVersion, profile: handler.profile },
          },
          client: result.client,
          ...result.blocks,
          notes: [...droppedPaths.map(passwordKeyNote), ...result.notes],
        };
      },
    );
  }
}
