/**
 * scoring/config.ts — every scoring constant that isn't stored with a rule.
 *
 * ⚠ Don't tune these: they are ss2's values, and changing one moves scores for everyone. See
 * `docs/parity.md`. Settings from the environment are in `src/config.ts`.
 */

/** ss2 `config.thresholds` — the ham/spam cut-offs applied to the total score. */
export const thresholds = {
  ham: -0.2,
  spam: 2.9,
} as const;

/** ss2 `config.messageLogging`. */
export const messageLogging = {
  isEnabled: true,
} as const;

/** ss2 `config.hints` — the caller-supplied hint that forces a spam verdict. */
export const hints = {
  forceToSpam: 100,
} as const;

/** ss2 `config.messageSanity` — used by the sanity-checker classifier. */
export const messageSanity = {
  shortBodyWordThreshold: 3,
  shortBodyScore: 2.5,
  testMessageScore: -30,
  oneJibberishWordScore: 4,
  wholeBodyIsSalutation: 4,
  badScriptScore: 4,
  repeatedWords: {
    wordLength: 3,
    threshold: 4,
    score: 5,
  },
} as const;

/**
 * ss2 `config.phraseScanner`.
 *
 * ⚠ `accumulator` is applied *after* the phrase score here, but *before* it in
 * the word scanner. That ordering difference is real and affects output — see
 * `docs/parity.md` (*Scoring traps*).
 */
export const phraseScanner = {
  cleanScore: -0.1,
  accumulator: 0.2,
} as const;

/** ss2 `config.wordScanner`. See the ordering warning on `phraseScanner`. */
export const wordScanner = {
  cleanScore: -0.1,
  accumulator: 0.1,
} as const;

/** ss2 `config.urlScanner`. */
export const urlScanner = {
  cleanScore: -0.1,
  alarmUrlScoreScore: 2,
  urlScore: 1.3,
  maxShortenerComponents: 3,
  longestComponentForShortener: 4,
  unknownUrlShortenerScore: 2,
} as const;

/** ss2 `config.senderIpReputation` — the reputation classifier's contribution. */
export const senderIpReputation = {
  heavySpammerScore: 20,
  knownSpammerScore: 3.2,
  ipIsInCountryBlockList: 100,
  ipIsInNotInCountryAllowList: 100,
  lowReputationCutoff: {
    threshold: 0.45,
    score: 50,
  },
} as const;

/** ss2 `config.suspiciousEmails`. The `*2` pairs are the harsher second tier. */
export const suspiciousEmails = {
  dotsInPrefix: {
    threshold2: 5,
    score2: 5,
    threshold: 3,
    score: 1.5,
  },
  unusualCharactersInPrefix: {
    threshold2: 3,
    score2: 5,
    threshold: 2,
    score: 1.5,
  },
  blockedSendingCountryDomain: {
    score: 5,
  },
} as const;

/**
 * ss2 `config.abuseThresholds` — used when selecting logged IPs for the
 * exported blocklist, not during message scoring.
 */
export const abuseThresholds = {
  spam: 10,
  totalAbuse: 5,
} as const;

/** ss2 `config.geoipdb`. */
export const geoipdb = {
  location: '/var/lib/GeoIP',
  useCountryNameLookup: true,
} as const;

/** Reload periods from ss2, in milliseconds. */
export const housekeeping = {
  reloadTrustedNetworkProvidersInterval: 86_400_000,
  reloadServices: 1000 * 60 * 15,
  reloadCountries: 1000 * 60 * 16,
  reloadBadFields: 1000 * 60 * 17,
  reloadSalutations: 1000 * 60 * 18,
  reloadBadPhrases: 1000 * 60 * 19,
  reloadBadOpeningPhrases: 1000 * 60 * 20,
  reloadBadWebHosts: 1000 * 60 * 11,
  reloadBadWords: 1000 * 60 * 12,
  reloadTrustedWebHosts: 1000 * 60 * 13,
  reloadBadWholeMessages: 1000 * 60 * 14,
  reloadRegexTests: 1000 * 60 * 15,
  reloadBadNetworks: 1000 * 60 * 22,
} as const;

/** One band of the reputation description ladder. */
export interface ReputationThreshold {
  readonly threshold: number;
  readonly description: string;
  readonly isOk: boolean;
}

/** The reputation verdict for a score, as `getReputation` returns it. */
export interface Reputation {
  score: number;
  description: string | null;
  isOk: boolean;
}

/**
 * IP reputation: the starting score, what each logged event takes off it, and the thresholds.
 * One hard block is enough to reach 0.
 */
export const ipReputation = {
  knownSpammerScore: 2.5,
  spammerThreshold: 3,
  heavySpammerThreshold: 7,
  blocklistScore: 150,
  countryRestrictionViolationScore: 100,
  badLoginThreshold: 4,
  networkAbuseThreshold: 1,
  vulnProbeThreshold: 1,
  logAsSpamIfCountryIsBlocked: true,
  logAsSpamIfCountryIsNotAllowed: true,

  /** The starting score for an IP with no recorded events. */
  baseScore: 0.95,

  /** Per-event deductions, previously inline in the controller. */
  weights: {
    spam: 0.11,
    failedLogin: 0.12,
    networkAbuse: 0.13,
    vulnProbe: 0.14,
    hardBlock: 1.0,
  },

  /**
   * Bands are evaluated in order and the *first* whose threshold exceeds the
   * score wins, so the order matters as much as the numbers. A score at or
   * above the highest threshold is 'Perfect'.
   */
  reputationThresholds: [
    { threshold: 0.1, description: 'The worst', isOk: false },
    { threshold: 0.3, description: 'Very poor', isOk: false },
    { threshold: 0.5, description: 'Poor', isOk: false },
    { threshold: 0.6, description: 'Probably poor', isOk: false },
    { threshold: 0.7, description: 'Suspicious', isOk: true },
    { threshold: 0.8, description: 'Sub-par', isOk: true },
    { threshold: 0.99, description: 'Neutral', isOk: true },
  ] as readonly ReputationThreshold[],
} as const;

/** The description for a reputation score. At or above the highest threshold it is 'Perfect'. */
export function getReputation(score: number): Reputation {
  const reputation: Reputation = { score, description: null, isOk: false };

  let highestThreshold = 0.0;
  for (const band of ipReputation.reputationThresholds) {
    if (reputation.description === null && score < band.threshold) {
      reputation.description = band.description;
      reputation.score = score;
      reputation.isOk = band.isOk;
    }
    if (band.threshold > highestThreshold) {
      highestThreshold = band.threshold;
    }
  }

  if (reputation.description === null && highestThreshold > 0.0 && score >= highestThreshold) {
    reputation.description = 'Perfect';
    reputation.score = score;
    reputation.isOk = true;
  }

  return reputation;
}

/** Everything above, as one object, for callers that prefer a single import. */
export const scoringConfig = {
  thresholds,
  messageLogging,
  hints,
  messageSanity,
  phraseScanner,
  wordScanner,
  urlScanner,
  senderIpReputation,
  suspiciousEmails,
  abuseThresholds,
  geoipdb,
  housekeeping,
  ipReputation,
} as const;

export type ScoringConfig = typeof scoringConfig;

/**
 * Constants for the v3 `registration@1` profile. Rule scores are in `pattern_rules`.
 */
export const registration = {
  thresholds: {
    ham: 0.0,
    spam: 2.9,
  },
  /** Registration-only copy of `suspiciousEmails.unusualCharactersInPrefix`. */
  unusualCharactersInLocalPart: {
    threshold2: 3,
    score2: 5,
    threshold: 2,
    score: 1.5,
  },
  dataCenterScore: 1.0,
  blockDataCenterScore: 10.0,
  heavySpammerScore: 100,
  hardBlockedScore: 100,
  knownSpammerScore: 3.2,
  lowReputationCutoff: {
    threshold: 0.45,
    score: 50,
  },
  ipCountryRestrictionScore: 100,
  blockedEmailCountryDomainScore: 5,
  forceSpamScore: 100,
} as const;
