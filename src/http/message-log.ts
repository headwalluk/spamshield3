/**
 * http/message-log.ts — writes legacy submissions to `recent_messages`.
 *
 * ⚠ Holds real messages, in tokenised form; `ss3 db clean` purges them. A failed write is logged and
 * never fails the request.
 */

import type { Knex } from 'knex';
import type { TokenisedMessage } from '../scoring/tokeniser.js';
import type { Sender } from '../scoring/classifiers/types.js';
import type { Classification } from '../scoring/message-checker.js';

export interface MessageLogEntry {
  sender: Sender;
  source: TokenisedMessage;
  fields: Record<string, string>;
  classification: Classification;
  classifiers: Record<string, unknown>;
  notes: string[];
  clientHostName: string;
}

/**
 * Save one scored message.
 *
 * ⚠ `sender_ip` can't be null, so a message sent without an `ip` fails the insert and isn't kept.
 * `result` is a `varchar(128)` with little room left: `docs/parity.md` (*Schema*).
 */
export function saveMessageLog(
  db: Knex,
  entry: MessageLogEntry,
  durationMs: number | null,
  onError: (error: unknown) => void,
): void {
  void db('recent_messages')
    .insert({
      sender_ip: entry.sender.ip,
      sender_country: entry.sender.country,
      caller_host_name: entry.clientHostName,
      message_body: entry.source.sanitisedWithoutSalutation,
      message_fields: JSON.stringify(entry.fields),
      is_ham: entry.classification.isHam ? 1 : 0,
      is_spam: entry.classification.isSpam ? 1 : 0,
      result: JSON.stringify(entry.classification),
      classifiers: JSON.stringify(entry.classifiers),
      notes: JSON.stringify(entry.notes),
      salutation: entry.source.salutation,
      time_to_result: durationMs,
    })
    .catch(onError);
}

/**
 * Writing the `recent_messages` row, behind a seam.
 *
 * ⚠ `save` returns `void`, not a promise — that is the fire-and-forget contract
 * made explicit in the type. A caller cannot accidentally await it and couple a
 * customer's response time to the log write.
 */
export interface MessageLogger {
  save(entry: MessageLogEntry, durationMs: number | null): void;
}

/** The production `MessageLogger`. */
export function createMessageLogger(db: Knex, onError: (error: unknown) => void): MessageLogger {
  return {
    save: (entry, durationMs) => {
      saveMessageLog(db, entry, durationMs, onError);
    },
  };
}
