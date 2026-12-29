/**
 * scoring/lookups.ts — the rule lists as the scorer sees them. Types only.
 *
 * `src/lookups/` implements them from the database. ⚠ Some methods take a `language` that they ignore, as
 * ss2 did.
 */

import type { SalutationLookup } from './tokeniser.js';

export type { SalutationLookup };

/** A rule that has been canonicalised through the tokeniser at reload time. */
export interface TokenisedRule {
  score: number;
}

export interface BadField extends TokenisedRule {
  type: string;
  value: string | null;
}

export interface BadFieldMeta {
  score: number;
}

export interface BadFieldsLookup {
  /** Every rule, as rows. */
  getValues(): readonly BadField[];
  /**
   * Rules indexed by `field_value`.
   *
   * ⚠ Indexed by value *alone*, so a value present under two `field_type`s
   * collapses to whichever row loaded last. ss2 does the same; the bad-field
   * classifier only ever looks up by value, so the index is what it consumes.
   */
  getAll(): Readonly<Record<string, BadFieldMeta>>;
}

/** Where imported bad networks came from, with the credit their publisher asks for. */
export interface NetworkSource {
  source: string;
  credit: string;
  copyright: string;
  termsUrl: string;
  publishedAt: string;
}

export interface BadNetworksLookup {
  /** CIDR strings, hand-entered then imported. Never mutated: a reload returns a new array. */
  getAll(): readonly string[];
  /** The imported sources whose ranges `getAll` includes. */
  getSources(): readonly NetworkSource[];
}

export interface BadOpeningPhrase extends TokenisedRule {
  phrase: string;
  /** When true the phrase is matched against the salutation-stripped body. */
  ignoreSalutation: boolean;
}

export interface BadOpeningPhrasesLookup {
  /** ⚠ `language` is accepted and ignored — every phrase is returned. */
  getAll(language?: string | null): readonly BadOpeningPhrase[];
}

export interface BadPhrase extends TokenisedRule {
  phrase: string;
  /** `phrase` wrapped in single spaces — precomputed for whole-word matching. */
  paddedPhrase: string;
}

export interface BadPhrasesLookup {
  /** ⚠ `language` is accepted and ignored — every phrase is returned. */
  getAll(language?: string | null): readonly BadPhrase[];
}

export interface BadWholeMessage extends TokenisedRule {
  sanitised: string;
}

export interface BadWholeMessagesLookup {
  /** ⚠ `language` is accepted and ignored. Ordered longest message first. */
  getAll(language?: string | null): readonly BadWholeMessage[];
}

export interface BadWebHostsLookup {
  /** Every known bad fqdn. */
  getAll(): readonly string[];
  /**
   * The score for an fqdn: an exact match, else the first matching partial
   * (suffix) rule. Returns 0 when nothing matches.
   */
  getScore(fqdn: string | null | undefined): number;
  /**
   * True when an *unknown* fqdn has the shape of a URL shortener — few enough
   * labels, and no label longer than the configured maximum.
   */
  looksLikeAnUnknownShortener(fqdn: string | null | undefined): boolean;
}

export interface BadWordsLookup {
  /**
   * ⚠ `language` is accepted and **ignored**: ss2 shadows the parameter with
   * its loop variable and searches every language. Preserved deliberately — see
   * the implementation.
   */
  getScore(language: string | null | undefined, word: string | null | undefined): number;
}

export interface CountryMeta {
  countryCode2: string;
  countryCode3: string | null;
  name: string;
  score: number;
}

export interface CountriesLookup {
  getValues(): Readonly<Record<string, CountryMeta>>;
  /** Always returns a meta — an unknown code yields the `XX` placeholder. */
  getCountry(countryCode2: string | null | undefined): CountryMeta;
  isValid(countryCode2: string | null | undefined): boolean;
  isTainted(countryCode2: string | null | undefined): boolean;
  getName(countryCode2: string | null | undefined): string;
}

export interface RegexTest {
  /** The pattern as stored, kept for diagnostics and rule management. */
  rawExpression: string;
  /**
   * ⚠ Compiled once per reload with the `g` flag and **shared across requests**,
   * so `lastIndex` persists between uses. Consumers must use `match`/`matchAll`
   * (which reset it) rather than repeated `.test()`/`.exec()`.
   */
  regex: RegExp;
  score: number;
  /** Matches must reach this count before the score is applied. */
  requiredMatchCount: number;
  scanFields: boolean;
  scanMessageSanitised: boolean;
  scanMessageRaw: boolean;
}

export interface RegexTestsLookup {
  getTests(): Readonly<Record<string, RegexTest>>;
}

export interface TrustedWebHostsLookup {
  getAll(): readonly string[];
  isTrusted(fqdn: string | null | undefined): boolean;
}

/** What a pattern rule is tested against (`pattern_targets`). */
export type PatternTarget = 'email' | 'username';

/** What a pattern match means (`pattern_purposes`): spam, or an address that can't receive mail. */
export type PatternPurpose = 'spam' | 'validity';

/** One enabled `pattern_rules` row, compiled. */
export interface PatternRule {
  slug: string;
  target: PatternTarget;
  purpose: PatternPurpose;
  /** Compiled without flags, so `.test()` holds no state between calls. */
  regex: RegExp;
  score: number;
}

export interface PatternRulesLookup {
  /** The enabled rules for one target, in id order. */
  getRules(target: PatternTarget): readonly PatternRule[];
}

export interface BlockedEmailsLookup {
  /** The score for a normalised address, or undefined when it isn't blocked. */
  getScore(address: string): number | undefined;
}

export interface DatacenterAsnsLookup {
  getAll(): readonly number[];
  includes(asn: number | null | undefined): boolean;
}

/**
 * The full set, as handed to the scoring pipeline.
 *
 * Classifiers should depend on the single interface they need rather than this
 * bundle; it exists so the pipeline has one thing to pass around and so a test
 * can build a complete set in one literal.
 */
export interface Lookups {
  badFields: BadFieldsLookup;
  badNetworks: BadNetworksLookup;
  badOpeningPhrases: BadOpeningPhrasesLookup;
  badPhrases: BadPhrasesLookup;
  badWebHosts: BadWebHostsLookup;
  badWholeMessages: BadWholeMessagesLookup;
  badWords: BadWordsLookup;
  blockedEmails: BlockedEmailsLookup;
  countries: CountriesLookup;
  datacenterAsns: DatacenterAsnsLookup;
  patternRules: PatternRulesLookup;
  regexTests: RegexTestsLookup;
  salutations: SalutationLookup;
  trustedWebHosts: TrustedWebHostsLookup;
}
