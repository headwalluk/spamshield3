/**
 * http/routes/ip.ts — the legacy IP reputation, event and allow-list routes.
 *
 * ⚠ Only `GET /ip/:ipAddress` uses a call from the quota. See `docs/api-legacy.md`.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import ipaddr from 'ipaddr.js';
import type { Knex } from 'knex';
import type { ReputationEngine } from '../../reputation/engine.js';
import type { IpEventLogger } from '../../reputation/events.js';
import { InvalidIpRequestError } from '../../reputation/errors.js';
import { IP_LOG_EVENT_TYPES } from '../../reputation/events.js';
import type { AllowListManager } from '../../reputation/allow-list.js';
import { sanitiseGroupName } from '../../reputation/allow-list.js';
import type { BadNetworksLookup } from '../../scoring/lookups.js';
import { sendData, sendError, sendOk } from '../responder.js';
import type { CallMeter } from '../metering.js';
import { Tier, tier } from '../guards.js';

export interface IpRouteOptions {
  db: Knex;
  reputation: ReputationEngine;
  eventLogger: IpEventLogger;
  allowList: AllowListManager;
  badNetworks: BadNetworksLookup;
  meter: CallMeter;
  /**
   * Records an administrative reset. See `POST /ip/:ipAddress/reset` — a global,
   * irreversible action that previously left no trace at all.
   */
  auditReset: (entry: ResetAuditEntry) => void;
}

export interface ResetAuditEntry {
  ipAddress: string;
  licenceId: number;
  clientHostName: string;
  rowsDeleted: number;
  at: Date;
}

interface IpParams {
  ipAddress?: string;
  groupName?: string;
}

interface EventBody {
  event?: unknown;
}

/** Answer a failed request. Only a message meant for the caller is sent; any other error is logged. */
function sendFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  error: unknown,
  statusCode: 400 | 500,
): FastifyReply {
  let message = 'Internal error';
  if (error instanceof InvalidIpRequestError) {
    message = error.message;
  } else {
    request.logger.error('legacy IP route failed', { error });
  }
  return sendError(request, reply, statusCode, message);
}

export function registerIpRoutes(app: FastifyInstance, options: IpRouteOptions): void {
  const { db, reputation, eventLogger, allowList, badNetworks, meter, auditReset } = options;

  // ── Always-allow list ────────────────────────────────────────────────────
  // These need a valid key but no calls left, so a used-up quota can't lock anyone out of their list.

  const getAllowList = async (
    request: FastifyRequest<{ Params: IpParams }>,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    try {
      const entries = await allowList.getAllowList(
        request.licence.id,
        request.params.groupName ?? null,
      );
      return sendData(request, reply, entries, 'allowList');
    } catch (error) {
      return sendFailure(request, reply, error, 400);
    }
  };

  app.get<{ Params: IpParams }>('/ip/allow', tier(Tier.Valid), getAllowList);
  app.get<{ Params: IpParams }>('/ip/allow/:groupName', tier(Tier.Valid), getAllowList);

  const addToAllowList = async (
    request: FastifyRequest<{ Params: IpParams }>,
    reply: FastifyReply,
  ): Promise<FastifyReply> => {
    const body = (request.body ?? {}) as { ip?: string; ttl?: number | string };

    // ⚠ ss2's group-name fallback chain: the path parameter, then the caller's
    // own host name, then the literal 'general'. The middle step is why the
    // *unfolded* `clientHostName` matters — two spellings of one host would
    // produce two groups.
    const groupName =
      sanitiseGroupName(request.params.groupName) ?? request.licence.clientHostName ?? 'general';

    try {
      await allowList.addToAllowList(
        request.licence.id,
        body.ip ?? '',
        groupName || 'general',
        body.ttl ?? null,
      );
      // ⚠ ss2 sends a *null* payload under the default `response` key, with the
      // human text in `messages`. Unusual, but it is the recorded shape.
      return sendData(request, reply, null, undefined, `Added ${body.ip} to the always-allow list`);
    } catch (error) {
      return sendFailure(request, reply, error, 400);
    }
  };

  app.post<{ Params: IpParams }>('/ip/allow', tier(Tier.Valid), addToAllowList);
  app.post<{ Params: IpParams }>('/ip/allow/:groupName', tier(Tier.Valid), addToAllowList);

  // ── Tier 3 — reputation lookups and event logging ────────────────────────

  app.get<{ Params: IpParams }>(
    '/ip/:ipAddress',
    tier(Tier.Quota),
    async (request: FastifyRequest<{ Params: IpParams }>, reply: FastifyReply) => {
      try {
        const result = await reputation.getIpAddressReputation(
          request.params.ipAddress ?? '',
          request.licence.id,
        );

        // ⚠ One of only two metered routes. Fire and forget, as ss2 does — the
        // caller has their answer and a billing failure must not cost it.
        meter.record(request.licence, 'ip-reputation').catch((error: unknown) => {
          request.logger.error('logApiCall failed', { error });
        });

        return sendData(request, reply, result, 'ipReputation');
      } catch (error) {
        // ⚠ 400, not 500 — ss2 treats an unparseable address as a bad request,
        // and the engine rejects rather than returning a placeholder.
        return sendFailure(request, reply, error, 400);
      }
    },
  );

  app.post('/ips', tier(Tier.Quota), async (request: FastifyRequest, reply: FastifyReply) => {
    const body = (request.body ?? {}) as { ips?: unknown };

    if (!Array.isArray(body.ips)) {
      return sendError(request, reply, 400, 'Invalid request');
    }

    // ⚠ Invalid and duplicate addresses are silently dropped rather than
    // reported — the response simply contains fewer entries than the request.
    const seen: string[] = [];
    for (const candidate of body.ips as unknown[]) {
      if (typeof candidate !== 'string' || !candidate || !ipaddr.isValid(candidate)) {
        continue;
      }
      if (!seen.includes(candidate)) {
        seen.push(candidate);
      }
    }

    // ⚠ An all-invalid list is a 200 with an empty array, not an error. ss2
    // has the error branch written and commented out.
    if (seen.length === 0) {
      return sendData(request, reply, [], 'ipReputations');
    }

    try {
      const reputations = await Promise.all(
        seen.map((ipAddress) => reputation.getIpAddressReputation(ipAddress, request.licence.id)),
      );
      // ⚠ Gated by the quota but deliberately NOT metered — see the header.
      return sendData(request, reply, reputations, 'ipReputations');
    } catch (error) {
      return sendFailure(request, reply, error, 400);
    }
  });

  app.post<{ Params: IpParams }>(
    '/ip/:ipAddress',
    tier(Tier.Quota),
    async (request: FastifyRequest<{ Params: IpParams }>, reply: FastifyReply) => {
      const ipAddress = request.params.ipAddress ?? '';
      const body = (request.body ?? {}) as EventBody;

      // The validation ladder, in ss2's order — the order decides which message
      // a caller gets when more than one thing is wrong.
      if (!ipaddr.isValid(ipAddress)) {
        return sendError(request, reply, 400, 'Invalid IP address');
      }

      if (body.event === undefined) {
        return sendError(request, reply, 400, 'Property not specified: event');
      }

      if (typeof body.event !== 'string' || !IP_LOG_EVENT_TYPES.includes(body.event as never)) {
        return sendError(
          request,
          reply,
          400,
          `Invalid event. Valid values: ${IP_LOG_EVENT_TYPES.join('|')}`,
        );
      }

      // ⚠ `always-allow` is a known event that this route refuses. Logging one would add an all-zero
      // `ip_log` row, which clears a bad network's `isHardBlocked`: `docs/parity.md` (*Reputation*).
      if (body.event === 'always-allow') {
        return sendError(request, reply, 400, 'Always allow **NOT YET IMPLEMENTED**');
      }

      try {
        await eventLogger.logIpEvent(ipAddress, body.event, request.licence);
        return sendOk(request, reply);
      } catch (error) {
        return sendFailure(request, reply, error, 400);
      }
    },
  );

  // ── Tier 4 — admin ───────────────────────────────────────────────────────

  app.post<{ Params: IpParams }>(
    '/ip/:ipAddress/reset',
    tier(Tier.Admin),
    async (request: FastifyRequest<{ Params: IpParams }>, reply: FastifyReply) => {
      const ipAddress = request.params.ipAddress ?? '';
      const body = (request.body ?? {}) as EventBody;

      if (!ipaddr.isValid(ipAddress)) {
        return sendError(request, reply, 400, 'Invalid IP address');
      }

      if (body.event === undefined) {
        return sendError(request, reply, 400, 'Property not specified: event');
      }

      if (body.event === 'all') {
        try {
          // ⚠ Clears the address for every account, and can't be undone.
          const rowsDeleted = await db('ip_log').where('address', ipAddress).delete();

          auditReset({
            ipAddress,
            licenceId: request.licence.id,
            clientHostName: request.licence.clientHostName,
            rowsDeleted,
            at: new Date(),
          });

          return sendOk(request, reply);
        } catch (error) {
          return sendFailure(request, reply, error, 500);
        }
      }

      if (typeof body.event !== 'string' || !IP_LOG_EVENT_TYPES.includes(body.event as never)) {
        return sendError(request, reply, 400, `Invalid event: ${String(body.event)}`);
      }

      // Only `all` can be reset. ss2 answered 200 to any other event and did nothing.
      return sendError(
        request,
        reply,
        400,
        `Selective reset is not supported: only event 'all' is honoured`,
      );
    },
  );

  app.get('/bad-networks', tier(Tier.Admin), async (request, reply) =>
    sendData(request, reply, badNetworks.getAll(), 'badNetworks', undefined, {
      networkSources: badNetworks.getSources(),
    }),
  );
}
