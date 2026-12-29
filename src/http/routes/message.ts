/**
 * http/routes/message.ts — `POST /message`: score, log, meter and record a spam event.
 *
 * ⚠ `RESULT_KEYS` is the contract. `scriptRestriction` is echoed back and `countryRestriction` isn't,
 * as in ss2.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { checkMessage } from '../../scoring/message-checker.js';
import type { ClassifierRegistry, MessageCheckInput } from '../../scoring/message-checker.js';
import type { Lookups } from '../../scoring/lookups.js';
import type { IpEventLogger } from '../../reputation/events.js';
import { sendData, sendError } from '../responder.js';
import type { CallMeter } from '../metering.js';
import type { MessageLogger } from '../message-log.js';
import { Tier, tier } from '../guards.js';

/**
 * The keys of the `result` block, in ss2's construction order.
 *
 * Exported so `tests/http-message.test.ts` can assert the response has exactly
 * these and no more — the check that would catch `source`, `fields`, `licence`
 * or `scoringDefects` leaking into a caller's hands.
 */
export const RESULT_KEYS = [
  'classification',
  'isIpLoggingEnabled',
  'classifiers',
  'sender',
  'scriptRestriction',
] as const;

export interface MessageRouteOptions {
  registry: ClassifierRegistry;
  lookups: Lookups;
  /** Records the metered call. Fire and forget — see the call site. */
  meter: CallMeter;
  /** Writes the `recent_messages` row. Omit to disable message logging entirely. */
  messageLogger?: MessageLogger;
  /** The event logger. Scoring a message spam writes a `spam` event for its sender. */
  eventLogger: IpEventLogger;
}

/** The request body ss2 accepts. Every value arrives as a string when form-encoded. */
interface MessageBody {
  message?: unknown;
  fields?: Record<string, unknown>;
  ip?: string;
  countryRestriction?: MessageCheckInput['countryRestriction'];
  scriptRestriction?: MessageCheckInput['scriptRestriction'];
}

export function registerMessageRoutes(app: FastifyInstance, options: MessageRouteOptions): void {
  const { registry, lookups, meter, messageLogger, eventLogger } = options;

  app.post('/message', tier(Tier.Quota), async (request: FastifyRequest, reply: FastifyReply) => {
    const body = (request.body ?? {}) as MessageBody;

    // A `message` that isn't a string is refused here, so the pipeline only ever scores strings.
    if (body.message !== undefined && typeof body.message !== 'string') {
      return sendError(request, reply, 400, 'Invalid message');
    }

    // Optional keys are spread in only when present: under
    // `exactOptionalPropertyTypes` an explicit `undefined` is not the same as
    // an absent key, and the pipeline distinguishes the two.
    const input: MessageCheckInput = {
      // ss2 defaults an absent message to the empty string and scores it.
      message: body.message ?? '',
      ...(body.fields ? { fields: body.fields } : {}),
      ...(body.ip ? { ip: body.ip } : {}),
      ...(body.countryRestriction ? { countryRestriction: body.countryRestriction } : {}),
      ...(body.scriptRestriction ? { scriptRestriction: body.scriptRestriction } : {}),
    };

    let result;
    try {
      result = await checkMessage(registry, lookups, input, {
        language: request.licence.language ?? '',
        clientHostName: request.licence.clientHostName,
      });
    } catch (error) {
      // ⚠ Fail closed. ss2 originally had no `.catch()` here and a rejected
      // classifier left the request hanging until the client timed out; a 500
      // is strictly better than a hang. Never fall through to a Neutral
      // verdict — an unscored message must not read as a clean one.
      request.logger.error('message scan failed', { error });
      return sendError(request, reply, 500, 'Internal error while scanning the message');
    }

    // ⚠ An internal defect, never sent to the caller. Empty across all 1,427
    // replayed corpus rows, so anything here is worth a loud log line.
    if (result.scoringDefects.length > 0) {
      request.logger.error('non-finite classifier score', { defects: result.scoringDefects });
    }

    if (messageLogger) {
      messageLogger.save(
        {
          sender: result.sender,
          source: result.source,
          // ss2 logs the *coerced* fields, which is what it scored.
          fields: result.fields,
          classification: result.classification,
          classifiers: result.classifiers,
          notes: result.notes,
          clientHostName: request.licence.clientHostName,
        },
        Date.now() - request.timing.start.getTime(),
      );
    }

    // ⚠ Fire and forget, as ss2 does. A metering failure must not cost the
    // caller their answer — they have already been scored.
    meter.record(request.licence, 'classify-message').catch((error: unknown) => {
      request.logger.error('logApiCall failed', { error });
    });

    // ⚠ A spam verdict lowers the sender's reputation for every account. It is awaited before replying.
    if (result.isIpLoggingEnabled && result.classification.isSpam && result.sender.ip) {
      try {
        await eventLogger.logIpEvent(result.sender.ip, 'spam', request.licence);
      } catch (error) {
        // ss2 has no catch here: a failed insert leaves the promise rejected
        // and the response is never sent. Logging and continuing keeps the
        // caller's verdict, which is the part they asked for.
        request.logger.error('failed to log spam event', { error });
      }
    }

    // Built by construction rather than ss2's five `delete`s — see the header.
    const payload = {
      classification: result.classification,
      isIpLoggingEnabled: result.isIpLoggingEnabled,
      classifiers: result.classifiers,
      sender: result.sender,
      scriptRestriction: input.scriptRestriction,
    };

    // ⚠ The notes go out as the envelope's `messages` array, not inside
    // `result` — ss2 captures `message.notes` before deleting the key.
    return sendData(request, reply, payload, 'result', result.notes);
  });
}
