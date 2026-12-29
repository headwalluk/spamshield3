/**
 * v3/routes/provisioning.ts — `/v3/provisioning/*`: a shop managing the accounts it sells.
 *
 * See `docs/api-v3.md` (*Provisioning*). Every route needs the `provision` scope; the rules live in
 * `provisioning/service.ts`.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { PROVISION_SCOPE } from '../../auth/api-keys.js';
import { recordEnd } from '../../http/responder.js';
import type {
  AccountRequest,
  KeyChangeRequest,
  MintRequest,
  ProvisioningContext,
  ProvisioningOutcome,
  ProvisioningService,
} from '../../provisioning/service.js';
import { requireScope, v3Access, type V3Auth } from '../auth.js';
import { sendProblem } from '../problems.js';
import { secondsUntilUtcMidnight } from '../quota.js';

/** The access every provisioning route requires. */
export const PROVISION_ACCESS = requireScope(PROVISION_SCOPE);

/** The shop's own reference for an account: its customer or subscription id. */
const REF_SCHEMA = { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,64}$' } as const;

const NETWORKS_SCHEMA = {
  type: 'array',
  items: { type: 'string', maxLength: 64 },
  maxItems: 64,
} as const;

const ACCOUNT_PARAMS = {
  type: 'object',
  required: ['ref'],
  properties: { ref: REF_SCHEMA },
} as const;

const KEY_PARAMS = {
  type: 'object',
  required: ['ref', 'keyId'],
  properties: { ref: REF_SCHEMA, keyId: { type: 'integer', minimum: 1 } },
} as const;

/** Who is calling, for the service and the log. */
function contextFrom(request: FastifyRequest): ProvisioningContext {
  return {
    provisionerAccountId: request.licence.id,
    apiKeyId: request.v3Key?.id ?? 0,
    sourceAddress: request.clientAddress,
    today: request.timing.today,
  };
}

/** Send an outcome: the value with `timing`, or its problem. */
function respond<Value extends object>(
  request: FastifyRequest,
  reply: FastifyReply,
  outcome: ProvisioningOutcome<Value>,
): FastifyReply {
  let sent: FastifyReply;
  if (outcome.ok) {
    sent = reply.code(outcome.status).send({ timing: recordEnd(request.timing), ...outcome.value });
  } else {
    if (outcome.problem === 'provisioning-cap') {
      void reply.header('Retry-After', String(secondsUntilUtcMidnight(new Date())));
    }
    sent = sendProblem(request, reply, outcome.problem, outcome.extensions);
  }
  return sent;
}

/** Register the provisioning routes on the /v3 plugin. */
export function registerProvisioningRoutes(
  v3: FastifyInstance,
  auth: V3Auth,
  service: ProvisioningService,
): void {
  const access = v3Access(auth, PROVISION_ACCESS);

  v3.get('/provisioning/plans', access, async (request) => ({
    timing: recordEnd(request.timing),
    plans: await service.listPlans(),
  }));

  v3.get<{ Params: { ref: string } }>(
    '/provisioning/accounts/:ref',
    { ...access, schema: { params: ACCOUNT_PARAMS } },
    async (request, reply) =>
      respond(request, reply, await service.getAccount(contextFrom(request), request.params.ref)),
  );

  v3.put<{ Params: { ref: string }; Body: AccountRequest }>(
    '/provisioning/accounts/:ref',
    {
      ...access,
      schema: {
        params: ACCOUNT_PARAMS,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            email: { type: 'string', maxLength: 254 },
            name: { type: ['string', 'null'], maxLength: 100 },
            plan: { type: 'string', maxLength: 32 },
          },
        },
      },
    },
    async (request, reply) =>
      respond(
        request,
        reply,
        await service.putAccount(contextFrom(request), request.params.ref, request.body ?? {}),
      ),
  );

  v3.put<{ Params: { ref: string }; Body: { state: 'active' | 'on-hold' } }>(
    '/provisioning/accounts/:ref/state',
    {
      ...access,
      schema: {
        params: ACCOUNT_PARAMS,
        body: {
          type: 'object',
          required: ['state'],
          additionalProperties: false,
          properties: { state: { type: 'string', enum: ['active', 'on-hold'] } },
        },
      },
    },
    async (request, reply) =>
      respond(
        request,
        reply,
        await service.setState(contextFrom(request), request.params.ref, request.body.state),
      ),
  );

  v3.post<{ Params: { ref: string }; Body: MintRequest }>(
    '/provisioning/accounts/:ref/keys',
    {
      ...access,
      schema: {
        params: ACCOUNT_PARAMS,
        body: {
          type: 'object',
          required: ['mode'],
          additionalProperties: false,
          properties: {
            mode: { type: 'string', enum: ['website', 'custom'] },
            url: { type: 'string', maxLength: 2048 },
            label: { type: 'string', maxLength: 200 },
            legacy: { type: 'boolean' },
            allowedNetworks: NETWORKS_SCHEMA,
          },
        },
      },
    },
    async (request, reply) =>
      respond(
        request,
        reply,
        await service.mintKey(contextFrom(request), request.params.ref, request.body),
      ),
  );

  v3.patch<{ Params: { ref: string; keyId: number }; Body: KeyChangeRequest }>(
    '/provisioning/accounts/:ref/keys/:keyId',
    {
      ...access,
      schema: {
        params: KEY_PARAMS,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', maxLength: 200 },
            allowedNetworks: NETWORKS_SCHEMA,
          },
        },
      },
    },
    async (request, reply) =>
      respond(
        request,
        reply,
        await service.updateKey(
          contextFrom(request),
          request.params.ref,
          request.params.keyId,
          request.body ?? {},
        ),
      ),
  );

  v3.delete<{ Params: { ref: string; keyId: number } }>(
    '/provisioning/accounts/:ref/keys/:keyId',
    { ...access, schema: { params: KEY_PARAMS } },
    async (request, reply) =>
      respond(
        request,
        reply,
        await service.revokeKey(contextFrom(request), request.params.ref, request.params.keyId),
      ),
  );
}
