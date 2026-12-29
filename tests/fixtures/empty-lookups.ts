/**
 * A complete set of rule lists with nothing in them.
 *
 * A message then gets only the phrase, word and URL scanners' clean scores, of -0.1 each.
 */

import type { Lookups } from '../../src/scoring/lookups.js';

/**
 * Null-prototype rule map.
 *
 * ⚠ Never a plain `{}`: a rule literally named `__proto__` would not become an
 * own property on one, and the lookup would silently lose it. See
 * `docs/parity.md` (*Prototype keys*).
 */
export function ruleMap<Value>(rules: Record<string, Value>): Record<string, Value> {
  return Object.assign(Object.create(null) as Record<string, Value>, rules);
}

export function emptyLookups(): Lookups {
  return {
    badFields: { getValues: () => [], getAll: () => ruleMap({}) },
    badNetworks: { getAll: () => [], getSources: () => [] },
    badOpeningPhrases: { getAll: () => [] },
    badPhrases: { getAll: () => [] },
    badWebHosts: {
      getAll: () => [],
      getScore: () => 0,
      looksLikeAnUnknownShortener: () => false,
    },
    badWholeMessages: { getAll: () => [] },
    badWords: { getScore: () => 0 },
    blockedEmails: { getScore: () => undefined },
    countries: {
      getValues: () => ruleMap({}),
      getCountry: () => ({ countryCode2: 'XX', countryCode3: null, name: 'Unknown', score: 0 }),
      isValid: () => false,
      isTainted: () => false,
      getName: () => 'Unknown',
    },
    datacenterAsns: { getAll: () => [], includes: () => false },
    patternRules: { getRules: () => [] },
    regexTests: { getTests: () => ruleMap({}) },
    salutations: { getSalutations: () => [], getScore: () => 0 },
    trustedWebHosts: { getAll: () => [], isTrusted: () => false },
  } as unknown as Lookups;
}
