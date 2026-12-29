/**
 * auth/api-keys.ts — generating, hashing and displaying API keys.
 *
 * Keys are looked up by the SHA-256 of the presented value (`api_keys.key_hash`), so the plaintext
 * never needs to be stored. See `docs/accounts-sites-and-keys.md` (*API keys*).
 */

import { createHash, randomBytes } from 'node:crypto';

/** Mixed-case alphanumerics: the only characters the legacy `X-ApiKey` sanitiser keeps. */
const KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Scopes a new key gets unless the operator says otherwise. */
export const DEFAULT_KEY_SCOPES: readonly string[] = [
  'classify',
  'events',
  'feedback',
  'allow-list',
];

/** The scope a provisioner key holds, and only that. */
export const PROVISION_SCOPE = 'provision';

/** A plausible email address: something, @, a dotted domain. */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Legacy keys are 32 characters, matching the 116 keys carried over from ss2. */
export const LEGACY_KEY_LENGTH = 32;

/** New keys are `ss_` plus 40 characters, so secret scanners and grep can find a leak. */
export const PREFIXED_KEY_PREFIX = 'ss_';
export const PREFIXED_KEY_BODY_LENGTH = 40;

/** A Bearer token v3 will look up: an `ss_` key, nothing else. Legacy keys are legacy-only. */
const BEARER_TOKEN_PATTERN = /^ss_[A-Za-z0-9]{40}$/;
const LEGACY_KEY_PATTERN = /^[A-Za-z0-9]{32}$/;

/** Random characters from `KEY_ALPHABET`, by rejection sampling so no character is favoured. */
function randomKeyCharacters(length: number): string {
  const maximumUnbiased = Math.floor(256 / KEY_ALPHABET.length) * KEY_ALPHABET.length;
  let characters = '';

  while (characters.length < length) {
    for (const byte of randomBytes(length)) {
      if (byte >= maximumUnbiased) {
        continue;
      }
      characters += KEY_ALPHABET[byte % KEY_ALPHABET.length];
      if (characters.length === length) {
        break;
      }
    }
  }

  return characters;
}

/** A 32-character key for the legacy `X-ApiKey` routes, which v3 refuses. */
export function generateLegacyApiKey(): string {
  return randomKeyCharacters(LEGACY_KEY_LENGTH);
}

/** An `ss_` key, accepted only as a v3 Bearer token. */
export function generatePrefixedApiKey(): string {
  return PREFIXED_KEY_PREFIX + randomKeyCharacters(PREFIXED_KEY_BODY_LENGTH);
}

/** The SHA-256 digest stored in `api_keys.key_hash`. */
export function hashApiKey(key: string): Buffer {
  return createHash('sha256').update(key, 'utf8').digest();
}

/** The masked form stored in `api_keys.key_hint` and shown by the CLI. */
export function apiKeyHint(key: string): string {
  const visiblePrefix = key.startsWith(PREFIXED_KEY_PREFIX) ? PREFIXED_KEY_PREFIX.length + 4 : 4;
  return `${key.slice(0, visiblePrefix)}…${key.slice(-4)}`;
}

/** Whether a token has the shape of a legacy 32-character key. */
export function isLegacyShapedKey(token: string): boolean {
  return LEGACY_KEY_PATTERN.test(token);
}

/** Whether a Bearer token has the shape of a v3 key. */
export function isWellFormedBearerToken(token: string): boolean {
  return BEARER_TOKEN_PATTERN.test(token);
}
