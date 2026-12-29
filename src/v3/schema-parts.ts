/**
 * v3/schema-parts.ts — the JSON Schema fragments every classify kind shares.
 *
 * See `docs/api-v3.md` (*Requests and responses*). A kind composes its request schema from these,
 * so a shared key means the same thing on every route.
 */

import { IP_ADDRESS_FORMAT } from './validation.js';

/** The scripts the sanity checker has thresholds for. */
export const SCRIPT_SLUGS = ['latin', 'cyrillic', 'bengali', 'nonLatin'] as const;

const SCALAR_TYPES = ['string', 'number', 'boolean', 'null'];

/** The caller's own id for the object. */
export const REFERENCE_SCHEMA = { type: 'string', minLength: 1, maxLength: 128 } as const;

/** The device that submitted the object. */
export const CLIENT_SCHEMA = {
  type: 'object',
  properties: {
    ip: { type: 'string', format: IP_ADDRESS_FORMAT },
    userAgent: { type: 'string', maxLength: 1024 },
    acceptLanguage: { type: 'string', maxLength: 256 },
  },
} as const;

/** The site's own form fields: scalars, or one level of array or object. */
export const FIELDS_SCHEMA = {
  type: 'object',
  maxProperties: 100,
  // One level of array or object, as WordPress form plugins send compound fields.
  additionalProperties: {
    type: [...SCALAR_TYPES, 'array', 'object'],
    items: { type: SCALAR_TYPES },
    maxProperties: 50,
    additionalProperties: { type: SCALAR_TYPES },
  },
} as const;

/** A string held in `author` or `content`. */
export function textSchema(maxLength: number): { type: 'string'; maxLength: number } {
  return { type: 'string', maxLength };
}

/** `signals.forceSpam`, the legacy `force-to-spam` hint. */
export const FORCE_SPAM_SCHEMA = { type: 'boolean' } as const;

/** A count or duration a client observed, stored for later profiles. */
export const COUNT_SCHEMA = { type: 'integer', minimum: 0 } as const;

/** `policy.countryRestriction`. */
export const COUNTRY_RESTRICTION_SCHEMA = {
  type: 'object',
  required: ['mode', 'countryCodes'],
  properties: {
    mode: { enum: ['block-list', 'allow-list'] },
    countryCodes: {
      type: 'array',
      maxItems: 300,
      items: { type: 'string', pattern: '^[A-Z]{2}$' },
    },
  },
} as const;

/** `policy.scriptRestriction`. */
export const SCRIPT_RESTRICTION_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(
    SCRIPT_SLUGS.map((slug) => [slug, { type: 'number', minimum: 0, maximum: 1 }]),
  ),
} as const;

/** `policy.allowLinks`: unlisted hosts in the body cost nothing. */
export const ALLOW_LINKS_SCHEMA = { type: 'boolean' } as const;

/** The request shapes the shared parts validate to. */
export interface ClientPart {
  ip?: string;
  userAgent?: string;
  acceptLanguage?: string;
}

export interface CountryRestrictionPart {
  mode: 'block-list' | 'allow-list';
  countryCodes: string[];
}

export type ScriptRestrictionPart = Partial<Record<(typeof SCRIPT_SLUGS)[number], number>>;

/** The policy keys the content kinds share. */
export interface ContentPolicyPart {
  countryRestriction?: CountryRestrictionPart;
  scriptRestriction?: ScriptRestrictionPart;
  allowLinks?: boolean;
}
