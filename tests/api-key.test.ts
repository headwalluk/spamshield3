/**
 * API key generation, hashing and display pins.
 *
 * ⚠ Legacy keys must survive the legacy `X-ApiKey` sanitiser unchanged, or they could never
 * match their own row. `ss_` keys are v3-only, so they are exempt.
 */

import { createHash } from 'node:crypto';
import {
  apiKeyHint,
  generateLegacyApiKey,
  generatePrefixedApiKey,
  hashApiKey,
  isLegacyShapedKey,
  isWellFormedBearerToken,
} from '../src/auth/api-keys.js';
import { parseScopeList } from '../src/cli/commands/licences.js';
import { sanitiseApiKey } from '../src/http/licence.js';

describe('generateLegacyApiKey', () => {
  it('is 32 characters, matching the char(32) column', () => {
    expect(generateLegacyApiKey()).toHaveLength(32);
  });

  it('survives the legacy sanitiser unchanged', () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const key = generateLegacyApiKey();
      expect(sanitiseApiKey(key)).toBe(key);
    }
  });

  it('uses only mixed-case alphanumerics, as the live keys do', () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      expect(generateLegacyApiKey()).toMatch(/^[A-Za-z0-9]{32}$/);
    }
  });

  it('does not repeat itself', () => {
    const keys = new Set<string>();
    for (let attempt = 0; attempt < 500; attempt += 1) {
      keys.add(generateLegacyApiKey());
    }
    expect(keys.size).toBe(500);
  });

  it('reaches every character in the alphabet', () => {
    // Rejection sampling must not lop off the tail of the alphabet.
    const seen = new Set<string>();
    for (let attempt = 0; attempt < 500; attempt += 1) {
      for (const character of generateLegacyApiKey()) {
        seen.add(character);
      }
    }
    expect(seen.size).toBe(62);
  });
});

describe('generatePrefixedApiKey', () => {
  it('is ss_ plus 40 alphanumerics', () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      expect(generatePrefixedApiKey()).toMatch(/^ss_[A-Za-z0-9]{40}$/);
    }
  });
});

describe('hashApiKey', () => {
  it('is the SHA-256 that the migration backfill computes in SQL', () => {
    // 002 backfills with UNHEX(SHA2(`key`, 256)); both must agree byte for byte.
    const key = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    const expected = createHash('sha256').update(key).digest('hex');
    expect(hashApiKey(key).toString('hex')).toBe(expected);
    expect(hashApiKey(key)).toHaveLength(32);
  });
});

describe('apiKeyHint', () => {
  it('shows four characters at each end of a legacy key', () => {
    expect(apiKeyHint('AbCdEfGhIjKlMnOpQrStUvWxYz012345')).toBe('AbCd…2345');
  });

  it('keeps the ss_ prefix visible', () => {
    expect(apiKeyHint(`ss_WxYz${'a'.repeat(32)}9876`)).toBe('ss_WxYz…9876');
  });

  it('fits the varchar(16) column', () => {
    expect(apiKeyHint(generatePrefixedApiKey()).length).toBeLessThanOrEqual(16);
  });
});

describe('isWellFormedBearerToken', () => {
  it('accepts ss_ keys only', () => {
    expect(isWellFormedBearerToken(generatePrefixedApiKey())).toBe(true);
    expect(isWellFormedBearerToken(generateLegacyApiKey())).toBe(false);
  });

  it('recognises a legacy key, so v3 can say why it refused one', () => {
    expect(isLegacyShapedKey(generateLegacyApiKey())).toBe(true);
    expect(isLegacyShapedKey(generatePrefixedApiKey())).toBe(false);
  });

  it('rejects anything else', () => {
    expect(isWellFormedBearerToken('')).toBe(false);
    expect(isWellFormedBearerToken('a'.repeat(31))).toBe(false);
    expect(isWellFormedBearerToken(`ss_${'a'.repeat(39)}`)).toBe(false);
    expect(isWellFormedBearerToken(`xx_${'a'.repeat(40)}`)).toBe(false);
    expect(isWellFormedBearerToken(`${'a'.repeat(31)}-`)).toBe(false);
  });
});

describe('parseScopeList', () => {
  it('trims, drops empties and de-duplicates', () => {
    expect(parseScopeList(' classify, events,,classify ')).toEqual(['classify', 'events']);
  });
});
