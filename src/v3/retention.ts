/**
 * v3/retention.ts — replaces the personal data in stored classifications with salted hashes.
 *
 * Only the keys in `KEPT_PATHS` are kept as sent, so an unknown key is always hashed. See
 * `docs/privacy.md`.
 */

import { createHmac } from 'node:crypto';
import ipaddr from 'ipaddr.js';
import type { Knex } from 'knex';
import { parseAddress } from '../auth/networks.js';

/** A personal value, after the scrub. */
export interface ScrubbedValue {
  hash: string;
  domain?: string;
  network?: string;
}

/** Paths kept as sent: they describe the request or the site, never the person. */
const KEPT_PATHS: ReadonlySet<string> = new Set([
  'reference',
  'client.userAgent',
  'client.acceptLanguage',
  'content.format',
  'context.postUrl',
  'context.postTitle',
  'context.parentId',
  'context.forum',
  'context.threadId',
  'context.isNewThread',
]);

/** Path prefixes kept as sent: the caller's switches and settings. */
const KEPT_PREFIXES: readonly string[] = ['signals.', 'policy.'];

const EMAIL_PATH = 'author.email';
const IP_PATH = 'client.ip';
const IPV4_PREFIX_LENGTH = 24;
const IPV6_PREFIX_LENGTH = 48;

/**
 * The version of the scrub's rules. Raise it when `scrubDetail` changes, and `ss3 db clean` scrubs the detail
 * of older rows again.
 */
export const SCRUB_VERSION = 2;

/** Text that is a single email address and nothing else. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/;

/** Text with something like an email address anywhere in it. */
const EMAIL_WITHIN = /\S@\S/;

/** A plain host name. Anything else after an `@` may be more of what the person wrote. */
const DOMAIN_SHAPE = /^[\p{L}\p{N}](?:[\p{L}\p{N}.-]*[\p{L}\p{N}])?$/u;

/** The email scanner's note, which quotes everything after the first `@` in a field. */
const TAINTED_DOMAIN_NOTE = /^Sender domain "([\s\S]*)" is tainted$/;

/** HMAC-SHA256 of a value under the instance salt, as hex. */
export function hashValue(value: string, salt: string): string {
  return createHmac('sha256', salt).update(value).digest('hex');
}

/** The network an address is kept as: its /24 or /48, or null when it is not an address. */
export function networkOf(address: string): string | null {
  const parsed = parseAddress(address);
  let network: string | null = null;
  if (parsed !== null) {
    const prefixLength = parsed.kind() === 'ipv4' ? IPV4_PREFIX_LENGTH : IPV6_PREFIX_LENGTH;
    const cidr = `${parsed.toString()}/${prefixLength}`;
    const base =
      parsed.kind() === 'ipv4'
        ? ipaddr.IPv4.networkAddressFromCIDR(cidr)
        : ipaddr.IPv6.networkAddressFromCIDR(cidr);
    network = `${base.toString()}/${prefixLength}`;
  }
  return network;
}

/** An address's bytes with the host part zeroed to its /24 or /48; null when it is not one. */
export function networkBytes(addressBytes: Buffer | null): Buffer | null {
  let masked: Buffer | null = null;
  if (addressBytes !== null && (addressBytes.length === 4 || addressBytes.length === 16)) {
    const keptBytes = addressBytes.length === 4 ? IPV4_PREFIX_LENGTH / 8 : IPV6_PREFIX_LENGTH / 8;
    masked = Buffer.alloc(addressBytes.length);
    addressBytes.copy(masked, 0, 0, keptBytes);
  }
  return masked;
}

/** An email address as its hash, and its domain when that is a plain host name. */
export function scrubEmail(value: string, salt: string): ScrubbedValue {
  const normalised = value.trim().toLowerCase();
  const atIndex = normalised.lastIndexOf('@');
  const domain = atIndex >= 0 ? normalised.slice(atIndex + 1) : '';
  return { hash: hashValue(normalised, salt), ...(DOMAIN_SHAPE.test(domain) ? { domain } : {}) };
}

/** An IP address as its hash and network. */
export function scrubAddress(value: string, salt: string): ScrubbedValue {
  const parsed = parseAddress(value);
  const normalised = parsed === null ? value.trim() : parsed.toString();
  const network = networkOf(value);
  return { hash: hashValue(normalised, salt), ...(network !== null ? { network } : {}) };
}

/** Whether a path is kept as sent. */
function isKeptPath(path: string): boolean {
  return KEPT_PATHS.has(path) || KEPT_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/** Whether a value is a plain object. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** One value of a stored request, scrubbed according to its path. */
function scrubRequestValue(value: unknown, path: string, salt: string): unknown {
  let scrubbed: unknown = value;

  if (isKeptPath(path) || value === null || typeof value === 'boolean') {
    scrubbed = value;
  } else if (Array.isArray(value)) {
    scrubbed = value.map((item) => scrubRequestValue(item, path, salt));
  } else if (isPlainObject(value)) {
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, child] of Object.entries(value)) {
      result[key] = scrubRequestValue(child, path === '' ? key : `${path}.${key}`, salt);
    }
    scrubbed = { ...result };
  } else if (typeof value === 'string' && path === EMAIL_PATH) {
    scrubbed = scrubEmail(value, salt);
  } else if (typeof value === 'string' && path === IP_PATH) {
    scrubbed = scrubAddress(value, salt);
  } else if (typeof value === 'string') {
    scrubbed = { hash: hashValue(value.trim(), salt) };
  } else if (typeof value === 'number') {
    scrubbed = { hash: hashValue(String(value), salt) };
  }

  return scrubbed;
}

/** A stored request with its personal data replaced, shape kept. */
export function scrubInput(input: unknown, salt: string): unknown {
  return scrubRequestValue(input, '', salt);
}

/** One string of stored detail, replaced if it holds anything the person wrote. */
function scrubDetailText(text: string, salt: string): string | ScrubbedValue {
  const quotedDomain = TAINTED_DOMAIN_NOTE.exec(text)?.[1];
  let scrubbed: string | ScrubbedValue = text;
  if (EMAIL_SHAPE.test(text.trim())) {
    scrubbed = scrubEmail(text, salt);
  } else if (
    EMAIL_WITHIN.test(text) ||
    (quotedDomain !== undefined && !DOMAIN_SHAPE.test(quotedDomain))
  ) {
    scrubbed = { hash: hashValue(text.trim(), salt) };
  }
  return scrubbed;
}

/** Stored detail with any text holding an email address replaced. The rest is rule-level and kept. */
export function scrubDetail(detail: unknown, salt: string): unknown {
  let scrubbed: unknown = detail;
  if (typeof detail === 'string') {
    scrubbed = scrubDetailText(detail, salt);
  } else if (Array.isArray(detail)) {
    scrubbed = detail.map((item) => scrubDetail(item, salt));
  } else if (isPlainObject(detail)) {
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, child] of Object.entries(detail)) {
      result[key] = scrubDetail(child, salt);
    }
    scrubbed = { ...result };
  }
  return scrubbed;
}

/** One stored classification due for the scrub. */
export interface ScrubCandidate {
  id: Buffer;
  input: unknown;
  detail: unknown;
  clientIpBin: Buffer | null;
}

/** The scrubbed form of a stored row. */
export interface ScrubbedRow {
  id: Buffer;
  input: string | null;
  detail: string | null;
  clientIpBin: Buffer | null;
}

/** A row scrubbed under older rules, whose detail is due again. */
export type OutdatedRow = Pick<ScrubCandidate, 'id' | 'detail'>;

/** Where the scrub reads and writes stored classifications. */
export interface ScrubStore {
  /** Up to `limit` unscrubbed rows created before `cutoff`, oldest first. */
  findDue(cutoff: Date, limit: number): Promise<ScrubCandidate[]>;
  /** Write the scrubbed rows and stamp `scrubbed_at`, in one transaction. */
  saveScrubbed(rows: readonly ScrubbedRow[], scrubbedAt: Date): Promise<void>;
  /** Up to `limit` rows scrubbed by a version before `SCRUB_VERSION`. */
  findOutdated(limit: number): Promise<OutdatedRow[]>;
  /** Write the detail of outdated rows and record the version, in one transaction. */
  saveRescrubbed(rows: ReadonlyArray<Pick<ScrubbedRow, 'id' | 'detail'>>): Promise<void>;
}

/** What one scrub run did. */
export interface ScrubOutcome {
  scrubbed: number;
  /** Rows scrubbed under older rules whose detail was scrubbed again. */
  rescrubbed: number;
  /** Rows whose stored JSON did not parse; the column now holds `UNREADABLE_MARKER`. */
  unreadable: number;
}

/** What an unreadable column is replaced with, so the row shows why its data is gone. */
export const UNREADABLE_MARKER = { scrubError: 'stored JSON did not parse' } as const;

/** A stored JSON column: MariaDB returns text, MySQL an already-parsed value. */
type StoredJson = unknown;

/** Parse a stored JSON column, or report it unreadable. */
function parseStored(stored: StoredJson): { value: unknown; isReadable: boolean } {
  let parsed: { value: unknown; isReadable: boolean } = { value: stored ?? null, isReadable: true };
  if (typeof stored === 'string') {
    try {
      parsed = { value: JSON.parse(stored) as unknown, isReadable: true };
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error;
      }
      // Recorded durably: the column is overwritten with UNREADABLE_MARKER, and counted.
      parsed = { value: UNREADABLE_MARKER, isReadable: false };
    }
  }
  return parsed;
}

/** A stored detail column, scrubbed. */
function scrubStoredDetail(
  stored: StoredJson,
  salt: string,
): { detail: string | null; isReadable: boolean } {
  const { value, isReadable } = parseStored(stored);
  const scrubbed = isReadable ? scrubDetail(value, salt) : value;
  return { detail: value === null ? null : JSON.stringify(scrubbed), isReadable };
}

/** One stored row, scrubbed. */
export function scrubRow(
  candidate: ScrubCandidate,
  salt: string,
): { row: ScrubbedRow; isReadable: boolean } {
  const input = parseStored(candidate.input);
  const { detail, isReadable: isDetailReadable } = scrubStoredDetail(candidate.detail, salt);
  const scrubbedInput = input.isReadable ? scrubInput(input.value, salt) : input.value;
  return {
    row: {
      id: candidate.id,
      input: input.value === null ? null : JSON.stringify(scrubbedInput),
      detail,
      clientIpBin: networkBytes(candidate.clientIpBin),
    },
    isReadable: input.isReadable && isDetailReadable,
  };
}

/** How many rows one scrub batch reads and writes. */
export const SCRUB_BATCH_SIZE = 500;

/** Scrub the detail of every row last scrubbed under older rules, in batches, adding to `outcome`. */
async function rescrubOutdated(
  store: ScrubStore,
  options: { salt: string; batchSize: number },
  outcome: ScrubOutcome,
): Promise<void> {
  let isFinished = false;
  while (!isFinished) {
    const outdatedRows = await store.findOutdated(options.batchSize);
    const rescrubbedRows = outdatedRows.map((row) => {
      const { detail, isReadable } = scrubStoredDetail(row.detail, options.salt);
      outcome.unreadable += isReadable ? 0 : 1;
      return { id: row.id, detail };
    });
    if (rescrubbedRows.length > 0) {
      await store.saveRescrubbed(rescrubbedRows);
      outcome.rescrubbed += rescrubbedRows.length;
    }
    isFinished = outdatedRows.length < options.batchSize;
  }
}

/** Scrub every classification older than `retentionDays`, then any scrubbed under older rules. */
export async function scrubDueClassifications(
  store: ScrubStore,
  options: { retentionDays: number; salt: string; now?: Date; batchSize?: number },
): Promise<ScrubOutcome> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? SCRUB_BATCH_SIZE;
  const cutoff = new Date(now.getTime() - options.retentionDays * 24 * 60 * 60 * 1000);
  const outcome: ScrubOutcome = { scrubbed: 0, rescrubbed: 0, unreadable: 0 };
  let isFinished = false;

  while (!isFinished) {
    const candidates = await store.findDue(cutoff, batchSize);
    const scrubbedRows: ScrubbedRow[] = [];
    for (const candidate of candidates) {
      const { row, isReadable } = scrubRow(candidate, options.salt);
      scrubbedRows.push(row);
      outcome.unreadable += isReadable ? 0 : 1;
    }
    if (scrubbedRows.length > 0) {
      await store.saveScrubbed(scrubbedRows, now);
      outcome.scrubbed += scrubbedRows.length;
    }
    isFinished = candidates.length < batchSize;
  }

  await rescrubOutdated(store, { salt: options.salt, batchSize }, outcome);
  return outcome;
}

/** The production `ScrubStore`, on knex. */
export function createScrubStore(db: Knex): ScrubStore {
  return {
    findDue: async (cutoff, limit) => {
      const rows = (await db('classifications')
        .whereNull('scrubbed_at')
        .andWhere('created_at', '<', cutoff)
        .orderBy('created_at')
        .limit(limit)
        .select('id', 'input', 'detail', { clientIpBin: 'client_ip_bin' })) as ScrubCandidate[];
      return rows;
    },
    saveScrubbed: async (rows, scrubbedAt) => {
      await db.transaction(async (transaction) => {
        for (const row of rows) {
          await transaction('classifications').where('id', row.id).update({
            input: row.input,
            detail: row.detail,
            client_ip_bin: row.clientIpBin,
            scrubbed_at: scrubbedAt,
            scrub_version: SCRUB_VERSION,
          });
        }
      });
    },
    findOutdated: async (limit) =>
      (await db('classifications')
        .whereNotNull('scrubbed_at')
        .andWhere((versions) => {
          void versions.whereNull('scrub_version').orWhere('scrub_version', '<', SCRUB_VERSION);
        })
        .limit(limit)
        .select('id', 'detail')) as OutdatedRow[],
    saveRescrubbed: async (rows) => {
      await db.transaction(async (transaction) => {
        for (const row of rows) {
          await transaction('classifications')
            .where('id', row.id)
            .update({ detail: row.detail, scrub_version: SCRUB_VERSION });
        }
      });
    },
  };
}
