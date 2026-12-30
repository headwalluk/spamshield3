/**
 * v3/auth.ts — Bearer-key resolution and per-route access for /v3.
 *
 * See `docs/api-v3.md` (*Authentication*, *Scopes*). v3 accepts only `Authorization: Bearer`;
 * `X-ApiKey` and an `apikey` body field are legacy-only. `V3_ROUTE_ACCESS` is pinned by
 * `tests/v3-auth.test.ts`, as `ROUTE_TIERS` is for legacy.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Knex } from 'knex';
import { hashApiKey, isLegacyShapedKey, isWellFormedBearerToken } from '../auth/api-keys.js';
import {
  applyLicenceRow,
  findLicenceRowByKeyHash,
  keyRefusalFor,
  logKeyRefusal,
  type LicenceRow,
} from '../http/licence.js';
import { attributeRequest, type SiteStore } from '../sites/attribution.js';
import { normaliseCallerDomain } from '../sites/domains.js';
import { sendProblem } from './problems.js';
import { secondsUntilUtcMidnight } from './quota.js';

/** What /v3 knows about the authenticated key, beyond its licence. */
export interface V3KeyDetails {
  id: number;
  /** The site the key is pinned to, or null for an account or fleet key. */
  pinnedSiteId: number | null;
  hint: string | null;
  scopes: ReadonlySet<string>;
  licenceTitle: string | null;
}

/** A key's licence row plus its details. */
export interface KeyRecord {
  row: LicenceRow;
  scopes: string[];
  hint: string | null;
  licenceTitle: string | null;
}

/** Why a key hash that `findByKeyHash` did not return is still known to the server. */
export type InactiveKeyReason = 'revoked' | 'account-inactive';

/** What /v3 needs from the database to authenticate a request. */
export interface V3KeyStore {
  findByKeyHash(keyHash: Buffer, today: string): Promise<KeyRecord | undefined>;
  /** Why a key that failed `findByKeyHash` exists but is refused; undefined for an unknown key. */
  findInactiveReason?(keyHash: Buffer): Promise<InactiveKeyReason | undefined>;
}

/** The `reason` member of an `invalid-credentials` problem (`docs/api-v3.md`). */
export type InvalidCredentialsReason = 'malformed' | 'legacy-key' | 'unknown' | InactiveKeyReason;

const INVALID_CREDENTIALS_DETAIL: Readonly<Record<InvalidCredentialsReason, string>> = {
  malformed: 'The key is not in the v3 format: ss_ followed by 40 letters and digits.',
  'legacy-key': 'v3 accepts only ss_ keys. Legacy 32-character keys work on the legacy routes.',
  unknown: 'No key matches. Check that it was copied in full.',
  revoked: 'This key was revoked. Create a new one in your account.',
  'account-inactive': "This key's account is not active.",
};

/** Send `401 invalid-credentials` with its `reason` and a `detail` for a human. */
function sendInvalidCredentials(
  request: FastifyRequest,
  reply: FastifyReply,
  reason: InvalidCredentialsReason,
): void {
  void reply.header('WWW-Authenticate', 'Bearer error="invalid_token"');
  sendProblem(request, reply, 'invalid-credentials', {
    reason,
    detail: INVALID_CREDENTIALS_DETAIL[reason],
  });
}

/** Everything /v3 route guards need: key lookup, and site attribution (null skips it). */
export interface V3Auth {
  keyStore: V3KeyStore;
  siteStore: SiteStore | null;
  autoRegisterSites: boolean;
}

/** The production `V3KeyStore`, on knex. */
export function createV3KeyStore(db: Knex): V3KeyStore {
  return {
    findByKeyHash: async (keyHash, today) => {
      const row = await findLicenceRowByKeyHash(db, keyHash, today);
      let record: KeyRecord | undefined;

      if (row) {
        const scopeRows = (await db('api_key_scopes')
          .join('scopes', 'scopes.id', 'api_key_scopes.scope_id')
          .where('api_key_scopes.api_key_id', row.api_key_id)
          .orderBy('scopes.id')
          .select('scopes.name')) as { name: string }[];
        const detailRow = (await db('api_keys')
          .join('licences', 'licences.id', 'api_keys.licence_id')
          .where('api_keys.id', row.api_key_id)
          .first({ hint: 'api_keys.key_hint', title: 'licences.title' })) as
          { hint: string | null; title: string | null } | undefined;
        record = {
          row,
          scopes: scopeRows.map((scopeRow) => scopeRow.name),
          hint: detailRow?.hint ?? null,
          licenceTitle: detailRow?.title ?? null,
        };
      }

      return record;
    },

    findInactiveReason: async (keyHash) => {
      // Unfiltered, unlike `findByKeyHash`: the key may be revoked or its account inactive.
      const row = (await db('api_keys')
        .leftJoin('licences', 'licences.id', 'api_keys.licence_id')
        .where('api_keys.key_hash', keyHash)
        .first({ keyIsActive: 'api_keys.is_active', accountIsActive: 'licences.is_active' })) as
        { keyIsActive: number; accountIsActive: number | null } | undefined;
      let reason: InactiveKeyReason | undefined;
      if (row && Number(row.keyIsActive) === 0) {
        reason = 'revoked';
      } else if (row && Number(row.accountIsActive ?? 0) === 0) {
        reason = 'account-inactive';
      }
      return reason;
    },
  };
}

/** The token from an `Authorization: Bearer` header, or null when there is none. */
export function bearerTokenFrom(header: string | undefined): string | null {
  let token: string | null = null;
  if (header) {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
    token = match?.[1] ?? '';
  }
  return token;
}

/** Who may call a /v3 route: anyone, any valid key, or a key holding one scope (optionally metered). */
export type V3Access =
  { kind: 'public' } | { kind: 'key' } | { kind: 'scope'; scope: string; metered: boolean };

export const PUBLIC: V3Access = { kind: 'public' };
export const ANY_KEY: V3Access = { kind: 'key' };

/** Access that requires a key holding `scope`. */
export function requireScope(scope: string): V3Access {
  return { kind: 'scope', scope, metered: false };
}

/** Access that requires `scope` and calls left in today's quota. */
export function requireMeteredScope(scope: string): V3Access {
  return { kind: 'scope', scope, metered: true };
}

/** Resolve the Bearer key onto the request; false when a problem response has been sent. */
async function authenticate(
  auth: V3Auth,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  const token = bearerTokenFrom(request.headers.authorization);
  let isAuthenticated = false;

  if (token === null) {
    void reply.header('WWW-Authenticate', 'Bearer');
    sendProblem(request, reply, 'missing-credentials', {
      detail: 'Send the key as Authorization: Bearer <key>.',
    });
  } else if (!isWellFormedBearerToken(token)) {
    sendInvalidCredentials(request, reply, isLegacyShapedKey(token) ? 'legacy-key' : 'malformed');
  } else {
    const keyHash = hashApiKey(token);
    let record: KeyRecord | undefined;
    let inactiveReason: InactiveKeyReason | undefined;
    try {
      record = await auth.keyStore.findByKeyHash(keyHash, request.timing.today);
      if (!record && auth.keyStore.findInactiveReason) {
        inactiveReason = await auth.keyStore.findInactiveReason(keyHash);
      }
    } catch (error) {
      request.logger.error('v3 key lookup failed', { error });
      sendProblem(request, reply, 'unavailable');
      return false;
    }

    const refusal = record ? keyRefusalFor(record.row, request.clientAddress) : null;

    if (record && refusal !== null) {
      logKeyRefusal(request, record.row, refusal, request.clientAddress);
      sendProblem(request, reply, refusal);
    } else if (record) {
      const callerHeader = request.headers['x-caller'];
      const callerDomain =
        typeof callerHeader === 'string' ? normaliseCallerDomain(callerHeader) : '';
      applyLicenceRow(request.licence, record.row, token, callerDomain);
      request.v3Key = {
        id: record.row.api_key_id,
        pinnedSiteId: record.row.pinned_site_id ?? null,
        hint: record.hint,
        scopes: new Set(record.scopes),
        licenceTitle: record.licenceTitle,
      };
      if (auth.siteStore) {
        await attributeRequest(auth.siteStore, request, record.row, {
          autoRegister: auth.autoRegisterSites,
        });
      }
      isAuthenticated = true;
    } else {
      sendInvalidCredentials(request, reply, inactiveReason ?? 'unknown');
    }
  }

  return isAuthenticated;
}

type PreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** The route options enforcing `access`: `{}` for public routes, else a `preHandler`. */
export function v3Access(auth: V3Auth, access: V3Access): { preHandler?: PreHandler } {
  if (access.kind === 'public') {
    return {};
  }

  return {
    preHandler: async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      let outcome: unknown = undefined;

      if (!(await authenticate(auth, request, reply))) {
        outcome = reply;
      } else if (access.kind === 'scope' && !request.v3Key?.scopes.has(access.scope)) {
        sendProblem(request, reply, 'insufficient-scope', { requiredScope: access.scope });
        outcome = reply;
      } else if (access.kind === 'scope' && access.metered && !request.licence.canMakeCalls) {
        void reply.header('Retry-After', String(secondsUntilUtcMidnight(new Date())));
        sendProblem(request, reply, 'quota-exhausted');
        outcome = reply;
      }

      return outcome;
    },
  };
}

/** The access each /v3 route requires, for the mapping test to read back. */
export const V3_ROUTE_ACCESS: ReadonlyArray<{ method: string; path: string; access: V3Access }> = [
  { method: 'GET', path: '/v3/ping', access: PUBLIC },
  { method: 'GET', path: '/v3/capabilities', access: PUBLIC },
  { method: 'GET', path: '/v3/kinds/:kind', access: PUBLIC },
  { method: 'GET', path: '/v3/account', access: ANY_KEY },
  { method: 'GET', path: '/v3/metrics', access: requireScope('instance-metrics') },
  {
    method: 'POST',
    path: '/v3/classify/contact-message',
    access: requireMeteredScope('classify'),
  },
  { method: 'POST', path: '/v3/classify/comment', access: requireMeteredScope('classify') },
  { method: 'POST', path: '/v3/classify/forum-post', access: requireMeteredScope('classify') },
  { method: 'POST', path: '/v3/classify/registration', access: requireMeteredScope('classify') },
  { method: 'POST', path: '/v3/classify/ip', access: requireMeteredScope('classify') },
  { method: 'GET', path: '/v3/provisioning/plans', access: requireScope('provision') },
  { method: 'GET', path: '/v3/provisioning/accounts/:ref', access: requireScope('provision') },
  { method: 'PUT', path: '/v3/provisioning/accounts/:ref', access: requireScope('provision') },
  {
    method: 'PUT',
    path: '/v3/provisioning/accounts/:ref/state',
    access: requireScope('provision'),
  },
  {
    method: 'POST',
    path: '/v3/provisioning/accounts/:ref/keys',
    access: requireScope('provision'),
  },
  {
    method: 'PATCH',
    path: '/v3/provisioning/accounts/:ref/keys/:keyId',
    access: requireScope('provision'),
  },
  {
    method: 'DELETE',
    path: '/v3/provisioning/accounts/:ref/keys/:keyId',
    access: requireScope('provision'),
  },
];
