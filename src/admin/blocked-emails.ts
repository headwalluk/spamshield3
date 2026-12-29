/**
 * admin/blocked-emails.ts — list, add, re-score and remove operator-blocked email addresses.
 *
 * See `docs/rules.md` (*Blocked email addresses*). Every address is normalised before it is stored
 * or looked up, so any spelling of an inbox finds its row. Each API worker picks up a change on its
 * next reload of `blocked-emails` (`RELOAD_MINUTES`).
 */

import type { Knex } from 'knex';
import { normaliseEmailAddress } from '../email/addresses.js';

/** The score a block gets when none is given. */
export const DEFAULT_BLOCKED_EMAIL_SCORE = 10;

/** `blocked_emails.note` is varchar(255). */
const NOTE_MAX_LENGTH = 255;

/** One `blocked_emails` row. */
export interface BlockedEmailRecord {
  id: number;
  address: string;
  score: number;
  note: string | null;
  createdAt: Date;
}

interface BlockedEmailRow {
  id: number;
  address: string;
  score: string | number;
  note: string | null;
  created_at: Date | string;
}

/** A row as a record. */
function recordFrom(row: BlockedEmailRow): BlockedEmailRecord {
  return {
    id: row.id,
    address: row.address,
    score: Number(row.score),
    note: row.note,
    createdAt: new Date(row.created_at),
  };
}

/** The normalised form of an address, or an error naming what was given. */
export function requireEmailAddress(raw: string): string {
  const address = normaliseEmailAddress(raw);
  if (address === null) {
    throw new Error(`"${raw}" is not an email address`);
  }
  return address;
}

/** Every block, newest first, optionally only those containing `search`. */
export async function listBlockedEmails(db: Knex, search?: string): Promise<BlockedEmailRecord[]> {
  const needle = search?.trim().toLowerCase() ?? '';
  const rows = (await db<BlockedEmailRow>('blocked_emails')
    .select('id', 'address', 'score', 'note', 'created_at')
    .modify((builder) => {
      if (needle !== '') {
        builder.whereRaw('INSTR(address, ?) > 0', [needle]);
      }
    })
    .orderBy('id', 'desc')) as BlockedEmailRow[];
  return rows.map(recordFrom);
}

/** The block for an address in any spelling, or undefined. */
export async function findBlockedEmail(
  db: Knex,
  raw: string,
): Promise<BlockedEmailRecord | undefined> {
  const row = (await db<BlockedEmailRow>('blocked_emails')
    .where({ address: requireEmailAddress(raw) })
    .first('id', 'address', 'score', 'note', 'created_at')) as BlockedEmailRow | undefined;
  return row === undefined ? undefined : recordFrom(row);
}

/** Block an address; returns the stored form, or throws when it is already blocked. */
export async function addBlockedEmail(
  db: Knex,
  raw: string,
  options: { score?: number; note?: string } = {},
): Promise<string> {
  const address = requireEmailAddress(raw);
  const score = options.score ?? DEFAULT_BLOCKED_EMAIL_SCORE;
  if (!Number.isFinite(score)) {
    throw new Error(`Score must be a finite number, got ${score}`);
  }
  const note = options.note?.trim() || null;
  if (note !== null && note.length > NOTE_MAX_LENGTH) {
    throw new Error(`The note is longer than ${NOTE_MAX_LENGTH} characters`);
  }
  const existing = await findBlockedEmail(db, address);
  if (existing !== undefined) {
    throw new Error(`${address} is already blocked (score ${existing.score})`);
  }
  await db('blocked_emails').insert({ address, score, note });
  return address;
}

/** Change a block's score, returning the previous one. */
export async function setBlockedEmailScore(db: Knex, raw: string, score: number): Promise<number> {
  const existing = await findBlockedEmail(db, raw);
  if (existing === undefined) {
    throw new Error(`${requireEmailAddress(raw)} is not blocked`);
  }
  if (!Number.isFinite(score)) {
    throw new Error(`Score must be a finite number, got ${score}`);
  }
  await db('blocked_emails').where({ id: existing.id }).update({ score });
  return existing.score;
}

/** Unblock an address in any spelling; returns the stored form. */
export async function removeBlockedEmail(db: Knex, raw: string): Promise<string> {
  const address = requireEmailAddress(raw);
  const deleted = await db('blocked_emails').where({ address }).delete();
  if (deleted === 0) {
    throw new Error(`${address} is not blocked`);
  }
  return address;
}
