/**
 * http/licence.ts — finds the licence behind a legacy request, and the checks each tier makes.
 *
 * See `docs/api-legacy.md` and `src/http/guards.ts`.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Knex } from 'knex';
import { hashApiKey } from '../auth/api-keys.js';
import { isAddressAllowed, networksFromColumn } from '../auth/networks.js';
import { sendError } from './responder.js';

/**
 * ss2's `res.locals.licence`.
 *
 * The unauthenticated default is a real object with id `0`, not null — see
 * `emptyLicence`.
 */
export interface Licence {
  id: number;
  apiKey: string;
  apiKeyId: number | undefined;
  isActive: boolean;
  isAdmin: boolean;
  isMagic: boolean;
  isUnmetered: boolean;
  dailyQuota: number;
  callsMadeToday: number;
  callsRemaining: number;
  canMakeCalls: boolean;
  language: string | undefined;
  clientHostName: string;
  /** False when the account's classifications are stored already scrubbed (`licences.store_inputs`). */
  storeInputs: boolean;
}

/**
 * The licence every request starts with, before a key is looked up.
 *
 * ⚠ A missing or unknown key isn't an error at this point. The tier's guard decides, because some
 * routes answer without a key. `isMagic` is never true.
 */
export function emptyLicence(): Licence {
  return {
    id: 0,
    apiKey: '',
    apiKeyId: undefined,
    isActive: false,
    isAdmin: false,
    isMagic: false,
    isUnmetered: false,
    dailyQuota: 0,
    callsMadeToday: 0,
    callsRemaining: 0,
    canMakeCalls: false,
    language: undefined,
    clientHostName: '',
    storeInputs: true,
  };
}

/**
 * Strip everything but letters and digits from an `X-ApiKey` header.
 *
 * ⚠ So a legacy key may hold nothing else, or it could never match its own row.
 */
export function sanitiseApiKey(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, '');
}

/**
 * Normalise the caller's host name.
 *
 * ⚠ It doesn't lower-case, so `WWW.` isn't stripped. The result is stored with events and names
 * allow-list groups, so changing it would split existing groups. See `docs/parity.md` (*Legacy API*).
 */
export function sanitiseCallerHost(value: string): string {
  const stripped = value.replace(/[^a-zA-Z0-9.\-_]/g, '');

  if (stripped.length > 4 && stripped.substring(0, 4) === 'www.') {
    return stripped.substring(4);
  }

  return stripped;
}

/** What licence resolution needs from the database. An interface, so tests can supply a fake. */
export interface LicenceStore {
  findByApiKey(apiKey: string, today: string): Promise<LicenceRow | undefined>;
}

export interface LicenceRow {
  licence_id: number;
  api_key_id: number;
  language: string;
  is_active: number;
  is_admin: number;
  is_unmetered: number;
  calls_made_today: string | number;
  daily_call_quota: number;
  /** True when the key matched its plaintext column but not its hash. */
  matched_by_plaintext?: boolean;
  /** The site the key is pinned to, or null for an account or fleet key. */
  pinned_site_id?: number | null;
  /** The account's cap on auto-registered sites; null is no cap. */
  max_sites?: number | null;
  /** 1 when the key holds the `fleet` scope. */
  is_fleet?: number;
  /** 1 when the account's `last_seen_at` is unset or over an hour old. */
  account_is_stale?: number;
  /** 1 when the account is on hold. */
  is_paused?: number;
  /** 1 when the operator has blocked the account. */
  is_blocked?: number;
  /** The key's allowed networks, comma-separated, or null for anywhere. */
  allowed_networks?: string | null;
  /** 0 when the account opted out of storing requests as sent; absent means stored. */
  store_inputs?: number;
}

/** Why a matched key may not be used for this request, or null when it may. */
export type KeyRefusal = 'account-blocked' | 'account-on-hold' | 'source-not-allowed';

/** Check a matched key's account state and allowed networks against the request's address. */
export function keyRefusalFor(row: LicenceRow, clientAddress: string): KeyRefusal | null {
  let refusal: KeyRefusal | null = null;
  if (Number(row.is_blocked ?? 0) > 0) {
    refusal = 'account-blocked';
  } else if (Number(row.is_paused ?? 0) > 0) {
    refusal = 'account-on-hold';
  } else if (!isAddressAllowed(clientAddress, networksFromColumn(row.allowed_networks))) {
    refusal = 'source-not-allowed';
  }
  return refusal;
}

/** Refusals already logged by this worker, so a misconfigured client logs once, not per request. */
const loggedRefusals = new Set<string>();
const MAX_LOGGED_REFUSALS = 10_000;

/** Log a key refusal at warn, once per key, reason and address per worker. */
export function logKeyRefusal(
  request: FastifyRequest,
  row: LicenceRow,
  refusal: KeyRefusal,
  clientAddress: string,
): void {
  const refusalKey = `${row.api_key_id}:${refusal}:${clientAddress}`;
  if (!loggedRefusals.has(refusalKey)) {
    if (loggedRefusals.size >= MAX_LOGGED_REFUSALS) {
      loggedRefusals.clear();
    }
    loggedRefusals.add(refusalKey);
    request.logger.warn('API key refused', {
      accountId: row.licence_id,
      apiKeyId: row.api_key_id,
      refusal,
      clientAddress,
    });
  }
}

/** The production `LicenceStore`, on knex. */
export function createLicenceStore(db: Knex): LicenceStore {
  return {
    findByApiKey: (apiKey: string, today: string) => findLicenceRow(db, apiKey, today),
  };
}

/**
 * Find the licence for a presented key: by its hash, then by the plaintext column.
 *
 * ⚠ The plaintext fallback catches a key inserted without a hash (by hand, in SQL) and is
 * flagged so the caller can log it. It is removed with the plaintext column.
 */
async function findLicenceRow(
  db: Knex,
  apiKey: string,
  today: string,
): Promise<LicenceRow | undefined> {
  let row = await findLicenceRowByKeyHash(db, hashApiKey(apiKey), today);

  if (!row) {
    row = await selectLicenceRow(db, 'api_keys.key', apiKey, today);
    if (row) {
      row.matched_by_plaintext = true;
    }
  }

  return row;
}

/** The licence row for an active key with this hash, or undefined. */
export function findLicenceRowByKeyHash(
  db: Knex,
  keyHash: Buffer,
  today: string,
): Promise<LicenceRow | undefined> {
  return selectLicenceRow(db, 'api_keys.key_hash', keyHash, today);
}

/**
 * The licence query, matching one key column.
 *
 * ⚠ Inactive licences and revoked keys return no row, so callers see "No API Key specified". Calls are
 * counted by UTC date, so the quota resets at midnight UTC.
 */
async function selectLicenceRow(
  db: Knex,
  keyColumn: 'api_keys.key_hash' | 'api_keys.key',
  keyValue: Buffer | string,
  today: string,
): Promise<LicenceRow | undefined> {
  const rows = (await db
    .select({
      licence_id: 'licences.id',
      api_key_id: 'api_keys.id',
      language: 'api_keys.language',
      is_active: 'licences.is_active',
      is_admin: 'licences.is_admin',
      is_unmetered: 'licences.is_unmetered',
      daily_call_quota: 'licences.daily_call_quota',
      calls_made_today: db.raw(
        '(SELECT COUNT(*) FROM api_call_log WHERE api_call_log.licence_id = licences.id AND api_call_log.call_date = ?)',
        [today],
      ),
      pinned_site_id: 'api_keys.site_id',
      max_sites: 'licences.max_sites',
      is_fleet: db.raw(
        "EXISTS (SELECT 1 FROM api_key_scopes JOIN scopes ON scopes.id = api_key_scopes.scope_id WHERE api_key_scopes.api_key_id = api_keys.id AND scopes.name = 'fleet')",
      ),
      account_is_stale: db.raw(
        '(licences.last_seen_at IS NULL OR licences.last_seen_at < NOW() - INTERVAL 1 HOUR)',
      ),
      is_paused: 'licences.is_paused',
      is_blocked: 'licences.is_blocked',
      store_inputs: 'licences.store_inputs',
      allowed_networks: db.raw(
        "(SELECT GROUP_CONCAT(api_key_allowed_networks.cidr SEPARATOR ',') FROM api_key_allowed_networks WHERE api_key_allowed_networks.api_key_id = api_keys.id)",
      ),
    })
    .from('api_keys')
    .leftJoin('licences', 'licences.id', 'api_keys.licence_id')
    .where(keyColumn, keyValue)
    .andWhere('api_keys.is_active', 1)
    .andWhere('licences.is_active', 1)) as LicenceRow[];

  return rows[0];
}

/**
 * ss2's `setLicenceInfoFromRequest`, as a Fastify hook body.
 *
 * Resolves the licence onto the request and returns its row, for site attribution. It
 * never rejects a request on its own — only a database failure produces a response here
 * (a 500), exactly as ss2 does.
 */
export async function resolveLicence(
  store: LicenceStore,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<LicenceRow | undefined> {
  const licence = emptyLicence();
  request.licence = licence;

  const headers = request.headers;
  const body = (request.body ?? {}) as Record<string, unknown>;

  // ⚠ Header first, then an `apikey` field in the body. The plugin sends the
  // header, but the body fallback is documented API and some callers use it.
  let apiKey = '';
  const headerKey = headers['x-apikey'];
  if (typeof headerKey === 'string' && headerKey) {
    apiKey = sanitiseApiKey(headerKey);
  }
  if (!apiKey && typeof body['apikey'] === 'string') {
    apiKey = sanitiseApiKey(body['apikey']);
  }

  const callerHeader = headers['x-caller'];
  let callerHost = typeof callerHeader === 'string' ? sanitiseCallerHost(callerHeader) : '';

  // ⚠ Falls back to the caller's own address when no X-Caller was sent, so
  // `clientHostName` is never empty in practice — it is a host name *or* an IP.
  if (!callerHost) {
    const forwarded = headers['x-forwarded-for'];
    callerHost =
      (typeof forwarded === 'string' ? forwarded : undefined) ?? request.socket.remoteAddress ?? '';
  }

  if (!apiKey) {
    return undefined;
  }

  let row: LicenceRow | undefined;
  try {
    row = await store.findByApiKey(apiKey, request.timing.today);
  } catch (error) {
    request.logger.error('licence lookup failed', { error });
    await sendError(request, reply, 500, 'Internal error');
    return undefined;
  }

  if (!row) {
    // ⚠ Unrecognised key: the empty licence stays in place and the gates decide.
    return undefined;
  }

  // A blocked or on-hold account, or a key used from outside its networks, answers as an
  // unknown key does. Only accounts and keys with these set can reach this.
  const refusal = keyRefusalFor(row, request.clientAddress ?? '');
  if (refusal !== null) {
    logKeyRefusal(request, row, refusal, request.clientAddress ?? '');
    return undefined;
  }

  if (row.matched_by_plaintext) {
    request.logger.warn('API key matched by plaintext, not hash: run ss3 api-key rehash', {
      apiKeyId: row.api_key_id,
    });
  }

  applyLicenceRow(licence, row, apiKey, callerHost);
  return row;
}

/** Fill a licence from its database row; shared by legacy and /v3 resolution. */
export function applyLicenceRow(
  licence: Licence,
  row: LicenceRow,
  apiKey: string,
  callerHost: string,
): void {
  licence.id = row.licence_id;
  licence.apiKey = apiKey;
  licence.apiKeyId = row.api_key_id;
  licence.isActive = row.is_active > 0;
  licence.isAdmin = row.is_admin > 0;
  licence.isUnmetered = row.is_unmetered > 0;
  licence.callsMadeToday = parseInt(String(row.calls_made_today), 10);
  licence.dailyQuota = parseInt(String(row.daily_call_quota), 10);
  licence.language = row.language;
  licence.clientHostName = callerHost;
  licence.storeInputs = row.store_inputs === undefined || Number(row.store_inputs) > 0;

  // ⚠ An unmetered licence's remaining calls are pinned at the quota rather than
  // decremented, so the number a caller sees never moves. It is reported, not
  // just used internally — `GET /account` returns it.
  licence.callsRemaining = licence.isUnmetered
    ? licence.dailyQuota
    : licence.dailyQuota - licence.callsMadeToday;

  licence.canMakeCalls = licence.isActive && licence.callsRemaining > 0;
  if (licence.isAdmin || licence.isMagic) {
    licence.canMakeCalls = true;
  }
}

// ── The four tiers ─────────────────────────────────────────────────────────
//
// Each is a Fastify preHandler. They return `true` when the request may
// continue; a `false` return means a response has already been sent.

/** Tier 2 — ss2's `failIfNoLicence`. */
export async function failIfNoLicence(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  const licence = request.licence;

  if (licence.isMagic || licence.isAdmin) {
    return true;
  }

  if (!licence.apiKey) {
    await sendError(request, reply, 401, 'No API Key specified');
    return false;
  }

  if (!licence.isActive) {
    // ⚠ Unreachable via the query above, which filters inactive licences out in
    // SQL. Kept because it is ss2's stated intent and costs nothing.
    await sendError(request, reply, 401, 'Licence is not active');
    return false;
  }

  return true;
}

/** Tier 3 — ss2's `failIfCantMakeCalls`. */
export async function failIfCantMakeCalls(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  if (!request.licence.canMakeCalls) {
    // ⚠ ss2's typo — "pcalls" — reproduced verbatim. It is caller-visible output
    // and some client may already match on it, so it is contract until a
    // deliberate, co-ordinated change says otherwise.
    await sendError(request, reply, 401, 'No more API pcalls available today.');
    return false;
  }

  return true;
}

/** Refuse a licence that isn't an admin's. */
export async function failIfNotAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  const licence = request.licence;

  if (!licence.isMagic && !licence.isAdmin) {
    await sendError(request, reply, 401, 'Not authorised.');
    return false;
  }

  return true;
}
