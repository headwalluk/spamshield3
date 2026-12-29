/**
 * v3/ulid.ts — ULIDs: 48 bits of milliseconds then 80 random bits, as 26 Crockford base32 characters.
 *
 * See `docs/api-v3.md` (*Requests and responses*). Stored as `binary(16)`, sent as text.
 */

import { randomBytes } from 'node:crypto';

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_LENGTH = 26;
const ULID_BYTES = 16;
const TIMESTAMP_BYTES = 6;
const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

/** A ULID in both of its forms. */
export interface Ulid {
  text: string;
  bytes: Buffer;
}

/** The text form of 16 ULID bytes. */
export function ulidText(bytes: Buffer): string {
  if (bytes.length !== ULID_BYTES) {
    throw new Error(`A ULID is ${ULID_BYTES} bytes, not ${bytes.length}`);
  }

  let value = BigInt(`0x${bytes.toString('hex')}`);
  let text = '';
  for (let position = 0; position < ULID_LENGTH; position += 1) {
    text = CROCKFORD_ALPHABET[Number(value & 31n)]! + text;
    value >>= 5n;
  }
  return text;
}

/** The 16 bytes of a ULID's text form, or null when the text is not a ULID. */
export function ulidBytes(text: string): Buffer | null {
  let bytes: Buffer | null = null;
  const upper = text.toUpperCase();

  if (ULID_PATTERN.test(upper)) {
    let value = 0n;
    for (const character of upper) {
      value = (value << 5n) | BigInt(CROCKFORD_ALPHABET.indexOf(character));
    }
    bytes = Buffer.from(value.toString(16).padStart(ULID_BYTES * 2, '0'), 'hex');
  }

  return bytes;
}

/** A new ULID for `now`. */
export function generateUlid(now: Date = new Date()): Ulid {
  const bytes = Buffer.alloc(ULID_BYTES);
  bytes.writeUIntBE(now.getTime(), 0, TIMESTAMP_BYTES);
  randomBytes(ULID_BYTES - TIMESTAMP_BYTES).copy(bytes, TIMESTAMP_BYTES);
  return { text: ulidText(bytes), bytes };
}
