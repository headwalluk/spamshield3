/**
 * http/responder.ts — builds every legacy response.
 *
 * ⚠ The WordPress plugin discards a response without a top-level `timing` key, so every reply goes
 * through here.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { apiKeyHint } from '../auth/api-keys.js';
import type { Licence } from './licence.js';

/**
 * A request's timing. The dates are sent as ISO 8601 strings. `end` is 0 until `recordEnd` sets it.
 */
export interface Timing {
  start: Date;
  end: Date | number;
  duration: number;
  /** The UTC date, `YYYY-MM-DD`. Also the key the daily call quota counts against. */
  today: string;
}

/** ss2's `recordStart`. Called once, at the very start of every request. */
export function startTiming(): Timing {
  const start = new Date();

  return {
    start,
    end: 0,
    duration: 0,
    // ⚠ UTC, via toISOString — not the server's local date. The quota subquery
    // compares this against `api_call_log.call_date`, so changing it would move
    // every licence's daily reset.
    today: start.toISOString().split('T')[0] as string,
  };
}

/** ss2's `recordEnd`. Mutates in place, exactly as ss2 does. */
export function recordEnd(timing: Timing): Timing {
  timing.end = new Date();
  timing.duration = timing.end.getTime() - timing.start.getTime();
  return timing;
}

/** The bind address and mode, shown to admins and in development diagnostics. */
export interface ServerInfo {
  server: { host: string; port: number };
  isDevelopment: boolean;
}

/**
 * ss2's development-only `diagnostics` block.
 *
 * ⚠ Data responses only — never on OK/message/error replies — and ss2's own API
 * doc tells clients not to rely on it. It exposes the fully resolved licence,
 * so it must stay gated on `isDevelopment`. The key is shown as its hint.
 */
export function diagnosticsFor(serverInfo: ServerInfo, licence: Licence): Record<string, unknown> {
  return {
    server: serverInfo.server,
    isDevelopment: serverInfo.isDevelopment,
    licence: { ...licence, apiKey: licence.apiKey ? apiKeyHint(licence.apiKey) : '' },
  };
}

/**
 * Send a named value: `timing`, `diagnostics` (development only), the value, then `messages`.
 *
 * ⚠ The key order and each route's key name are part of the contract.
 */
export function sendData(
  request: FastifyRequest,
  reply: FastifyReply,
  data: unknown,
  dataName = 'response',
  messages?: string | string[],
  additionalData: Readonly<Record<string, unknown>> = {},
): FastifyReply {
  recordEnd(request.timing);

  const response: Record<string, unknown> = { timing: request.timing };

  if (request.serverInfo !== null) {
    response['diagnostics'] = diagnosticsFor(request.serverInfo, request.licence);
  }

  response[dataName] = data;
  Object.assign(response, additionalData);

  // ss2 coerces a bare string to a one-element array and omits the key entirely
  // when there is nothing to say.
  const normalised = Array.isArray(messages) ? messages : messages ? [messages] : [];
  if (normalised.length > 0) {
    response['messages'] = normalised;
  }

  return reply.code(200).send(response);
}

/**
 * ss2's `sendOk` — the acknowledgement shape.
 *
 * ⚠ The plugin checks `message === 'OK'` exactly for `POST /ip/{ip}`, so the
 * literal is contract, not a pleasantry.
 */
export function sendOk(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  recordEnd(request.timing);
  return reply.code(200).send({ timing: request.timing, message: 'OK' });
}

/** ss2's `sendMessage` — a custom status with a human message. */
export function sendMessage(
  request: FastifyRequest,
  reply: FastifyReply,
  code: number,
  message: string,
): FastifyReply {
  recordEnd(request.timing);
  return reply.code(code).send({ timing: request.timing, message });
}

/** ss2's `sendError` — every failure, 4xx and 5xx alike. */
export function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  code: number,
  message: string,
): FastifyReply {
  recordEnd(request.timing);
  return reply.code(code).send({ timing: request.timing, error: message });
}
