/**
 * scoring/registration.ts — the `registration@1` scorer. Pure: lookups and reputation are passed in.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/registration`). An email allow-list suppresses `spam` rules,
 * but never `validity` rules or addresses the operator has blocked.
 */

import ipaddr from 'ipaddr.js';
import type { IpReputation } from '../reputation/types.js';
import { scanBlockedEmails } from './blocked-emails.js';
import { registration as settings } from './config.js';
import type { Lookups, PatternPurpose, PatternRule } from './lookups.js';

/** Login-name fields, whose values the `username` rules also test. */
export const LOGIN_FIELD_NAMES = /^(user_login|user_name|username|account_username|login)$/i;

/** ipaddr.js ranges that can't be a sender's public address. */
const NON_PUBLIC_RANGES: ReadonlySet<string> = new Set([
  'private',
  'loopback',
  'linkLocal',
  'uniqueLocal',
  'unspecified',
  'carrierGradeNat',
]);

/** A registration, normalised for scoring. */
export interface RegistrationInput {
  /** Trimmed and lower-cased. */
  emailAddress: string;
  isClientIpPrivate: boolean;
  /** As sent, trimmed; undefined when absent. */
  username: string | undefined;
  /** Form fields as strings, with password-like keys already removed. */
  fields: Readonly<Record<string, string>>;
  forceSpam: boolean;
  blockDataCenters: boolean;
  countryRestriction: { mode: 'block-list' | 'allow-list'; countryCodes: string[] } | null;
  /** Usable suffixes, lower-cased. */
  emailAllowList: readonly string[];
}

/** The reputation facts the scorer reads. */
export type RegistrationReputation = Pick<
  IpReputation,
  'country' | 'isHeavySpammer' | 'isSpammer' | 'isHardBlocked' | 'isDataCenter' | 'score'
>;

/** One check's outcome, stored as rule-level detail. */
export interface RegistrationCheckResult {
  score: number;
  /** Rule slugs that matched, whether or not they scored. */
  matchedSlugs?: string[];
  /** True when the email allow-list switched findings off. */
  isSuppressed?: boolean;
  /** The purpose of the rule that scored, for the email rules. */
  scoredPurpose?: PatternPurpose | null;
  /** The blocked addresses found, for the blocked-email check. */
  blockedAddresses?: string[];
}

/** The checks in scoring order. */
export const REGISTRATION_CHECK_SLUGS = [
  'email-rules',
  'email-heuristics',
  'ip-reputation',
  'fields',
  'username',
  'hints',
  'blocked-email',
] as const;

export type RegistrationCheckSlug = (typeof REGISTRATION_CHECK_SLUGS)[number];

export interface RegistrationScore {
  score: number;
  isSpam: boolean;
  isHam: boolean;
  checks: Record<RegistrationCheckSlug, RegistrationCheckResult>;
  /** Scoring notes for the stored detail; they name no rule and echo no value. */
  notes: string[];
  isEmailAllowListed: boolean;
  allowListSuffix: string | null;
}

/** What the checks share while scoring. */
interface CheckContext {
  registration: RegistrationInput;
  reputation: RegistrationReputation;
  lookups: Lookups;
  isEmailAllowListed: boolean;
  notes: string[];
}

/** Round to three decimal places. */
export function sanitiseRegistrationScore(score: number): number {
  return Math.round(score * 1000.0) / 1000.0;
}

/** A note with its signed contribution, e.g. "Sender IP is in a datacenter (+1)". */
function scoreNote(note: string, score: number): string {
  const roundedScore = sanitiseRegistrationScore(score);
  return `${note} (${roundedScore >= 0 ? '+' : ''}${roundedScore})`;
}

/** Whether an address is in a range no public sender uses; IPv4-mapped IPv6 is unwrapped. */
export function isNonPublicAddress(address: string): boolean {
  return ipaddr.isValid(address) && NON_PUBLIC_RANGES.has(ipaddr.process(address).range());
}

/** The rules in `rules` that match `value`, which is trimmed and lower-cased first. */
export function matchingRules(rules: readonly PatternRule[], value: string): PatternRule[] {
  const normalised = value.trim().toLowerCase();
  return rules.filter((rule) => rule.regex.test(normalised));
}

/** The highest score among the rules, or 0 for none. */
function highestScore(rules: readonly PatternRule[]): number {
  return rules.reduce((highest, rule) => Math.max(highest, rule.score), 0);
}

/** The email rules: the highest counted match scores; the allow-list stops `spam` rules counting. */
function scanEmailRules(context: CheckContext, result: RegistrationCheckResult): void {
  const matches = matchingRules(
    context.lookups.patternRules.getRules('email'),
    context.registration.emailAddress,
  );
  const counted = context.isEmailAllowListed
    ? matches.filter((rule) => rule.purpose === 'validity')
    : matches;

  result.matchedSlugs = matches.map((rule) => rule.slug);
  result.isSuppressed = counted.length < matches.length;
  result.scoredPurpose = null;

  if (result.isSuppressed) {
    context.notes.push(
      'Email address matches a spam pattern, but the allow-list switches that off',
    );
  }
  if (counted.length > 0) {
    const winner = counted.reduce((best, rule) => (rule.score > best.score ? rule : best));
    result.score = winner.score;
    result.scoredPurpose = winner.purpose;
    context.notes.push(
      scoreNote(
        winner.purpose === 'validity'
          ? 'Email address cannot receive mail'
          : 'Email address matches a known spam pattern',
        winner.score,
      ),
    );
  }
}

/** Unusual local-part characters, the domain's bad_web_hosts score and a blocked country TLD. */
function scanEmailHeuristics(context: CheckContext, result: RegistrationCheckResult): void {
  const registration = context.registration;
  const atIndex = registration.emailAddress.lastIndexOf('@');
  const localPart = registration.emailAddress.slice(0, atIndex);
  const emailDomain = registration.emailAddress.slice(atIndex + 1);
  const findings: Array<{ score: number; note: string }> = [];
  const thresholds = settings.unusualCharactersInLocalPart;

  const unusualCharacterCount = (localPart.match(/[%&]/g) ?? []).length;
  if (unusualCharacterCount >= thresholds.threshold2) {
    findings.push({
      score: thresholds.score2,
      note: `Email address has ${unusualCharacterCount} unusual characters`,
    });
  } else if (unusualCharacterCount >= thresholds.threshold) {
    findings.push({
      score: thresholds.score,
      note: `Email address has ${unusualCharacterCount} unusual characters`,
    });
  }

  // The lookup indexes a plain store, so only an own, finite score counts.
  const domainScore = context.lookups.badWebHosts.getScore(emailDomain);
  if (typeof domainScore === 'number' && Number.isFinite(domainScore) && domainScore !== 0) {
    findings.push({ score: domainScore, note: 'Email address domain has a poor reputation' });
  }

  const restriction = registration.countryRestriction;
  if (restriction !== null && restriction.mode === 'block-list') {
    // A dotless domain slices to its last character, which never equals a ".cc" suffix.
    const topLevelDomain = emailDomain.slice(emailDomain.lastIndexOf('.'));
    const blockedSuffixes = restriction.countryCodes.map((code) => `.${code.toLowerCase()}`);
    if (blockedSuffixes.includes(topLevelDomain)) {
      findings.push({
        score: settings.blockedEmailCountryDomainScore,
        note: "Email address uses a blocked country's domain",
      });
    }
  }

  result.isSuppressed = findings.length > 0 && context.isEmailAllowListed;
  if (!result.isSuppressed) {
    for (const finding of findings) {
      result.score += finding.score;
      context.notes.push(scoreNote(finding.note, finding.score));
    }
  }
}

/** Spammer, hard-block, low reputation, data centre and country restriction. */
function scanIpReputation(context: CheckContext, result: RegistrationCheckResult): void {
  const registration = context.registration;
  const reputation = context.reputation;
  const addScore = (score: number, note: string): void => {
    result.score += score;
    context.notes.push(scoreNote(note, score));
  };

  if (registration.isClientIpPrivate) {
    context.notes.push(
      'client.ip is a private or loopback address; the caller is probably behind a proxy',
    );
  }

  if (reputation.isHeavySpammer) {
    addScore(settings.heavySpammerScore, 'Sender IP is a known heavy spammer');
  } else if (reputation.isSpammer) {
    addScore(settings.knownSpammerScore, 'Sender IP is a known spammer');
  }

  if (reputation.isHardBlocked) {
    addScore(settings.hardBlockedScore, 'Sender IP is hard-blocked');
  }

  const cutoff = settings.lowReputationCutoff;
  if (cutoff.threshold > 0 && reputation.score.value <= cutoff.threshold) {
    addScore(cutoff.score, 'Sender IP reputation is below the cut-off');
  }

  if (reputation.isDataCenter) {
    addScore(settings.dataCenterScore, 'Sender IP is in a datacenter');
    if (registration.blockDataCenters) {
      addScore(settings.blockDataCenterScore, 'Caller blocks datacenter IPs');
    }
  }

  // An unlocatable public address is '??', which fails an allow-list and never matches a
  // block-list. Private addresses are exempt: they are local developer setups, not a country.
  const restriction = registration.countryRestriction;
  const country = reputation.country ?? '??';
  if (restriction === null) {
    // No restriction requested.
  } else if (registration.isClientIpPrivate) {
    context.notes.push('client.ip is not public, so countryRestriction was not applied');
  } else if (restriction.mode === 'block-list' && restriction.countryCodes.includes(country)) {
    addScore(settings.ipCountryRestrictionScore, `Sender IP country (${country}) is blocked`);
  } else if (restriction.mode === 'allow-list' && !restriction.countryCodes.includes(country)) {
    addScore(settings.ipCountryRestrictionScore, `Sender IP country (${country}) is not allowed`);
  }
}

/** Known bad values (`bad_fields`, exact and case-sensitive) in the form fields and username. */
function scanFields(context: CheckContext, result: RegistrationCheckResult): void {
  const knownValues = context.lookups.badFields.getAll();
  const values = Object.values(context.registration.fields);
  if (context.registration.username !== undefined) {
    values.push(context.registration.username);
  }

  let badFieldCount = 0;
  let badFieldScore = 0;
  for (const value of values) {
    const known = Object.hasOwn(knownValues, value) ? knownValues[value] : undefined;
    const valueScore = known === undefined ? 0 : Number(known.score) || 0;
    if (valueScore !== 0) {
      badFieldCount += 1;
      badFieldScore += valueScore;
    }
  }

  if (badFieldCount > 0) {
    result.score += badFieldScore;
    context.notes.push(
      scoreNote(
        badFieldCount === 1
          ? 'A form field holds a known bad value'
          : `${badFieldCount} form fields hold known bad values`,
        badFieldScore,
      ),
    );
  }
}

/** The username rules, against `username` and the login-named fields; the highest scores. */
function scanUsername(context: CheckContext, result: RegistrationCheckResult): void {
  const rules = context.lookups.patternRules.getRules('username');
  const candidates: string[] = [];
  if (context.registration.username !== undefined) {
    candidates.push(context.registration.username);
  }
  for (const [fieldName, value] of Object.entries(context.registration.fields)) {
    if (LOGIN_FIELD_NAMES.test(fieldName)) {
      candidates.push(value);
    }
  }

  const matches = candidates.flatMap((candidate) => matchingRules(rules, candidate));
  result.matchedSlugs = [...new Set(matches.map((rule) => rule.slug))];
  if (matches.length > 0) {
    result.score = highestScore(matches);
    context.notes.push(scoreNote('A login name matches a known spam pattern', result.score));
  }
}

/** The caller's own spam signal. */
function scanHints(context: CheckContext, result: RegistrationCheckResult): void {
  if (context.registration.forceSpam) {
    result.score += settings.forceSpamScore;
    context.notes.push(
      scoreNote('Caller forces this registration to spam', settings.forceSpamScore),
    );
  }
}

/** Operator-blocked addresses in the email, the username and the form fields. */
function scanBlockedEmail(context: CheckContext, result: RegistrationCheckResult): void {
  const registration = context.registration;
  const found = scanBlockedEmails(
    [registration.emailAddress, registration.username ?? '', ...Object.values(registration.fields)],
    context.lookups.blockedEmails,
  );
  result.blockedAddresses = found.addresses.map((blocked) => blocked.address);
  if (found.addresses.length > 0) {
    result.score = found.score;
    context.notes.push(scoreNote('An email address is blocked for spam', found.score));
  }
}

const CHECKS: ReadonlyArray<{
  slug: RegistrationCheckSlug;
  scan: (context: CheckContext, result: RegistrationCheckResult) => void;
}> = [
  { slug: 'email-rules', scan: scanEmailRules },
  { slug: 'email-heuristics', scan: scanEmailHeuristics },
  { slug: 'ip-reputation', scan: scanIpReputation },
  { slug: 'fields', scan: scanFields },
  { slug: 'username', scan: scanUsername },
  { slug: 'hints', scan: scanHints },
  { slug: 'blocked-email', scan: scanBlockedEmail },
];

/** Score a normalised registration against its client's reputation. */
export function scoreRegistration(
  registration: RegistrationInput,
  reputation: RegistrationReputation,
  lookups: Lookups,
): RegistrationScore {
  const allowListSuffix =
    registration.emailAllowList.find((suffix) => registration.emailAddress.endsWith(suffix)) ??
    null;
  const isEmailAllowListed = allowListSuffix !== null;
  const notes: string[] = isEmailAllowListed ? ['Email address is allow-listed'] : [];
  const context: CheckContext = { registration, reputation, lookups, isEmailAllowListed, notes };
  const checks = {} as Record<RegistrationCheckSlug, RegistrationCheckResult>;
  let total = 0;

  for (const check of CHECKS) {
    const result: RegistrationCheckResult = { score: 0 };
    check.scan(context, result);
    result.score = sanitiseRegistrationScore(result.score);
    checks[check.slug] = result;
    total += result.score;
  }

  const score = sanitiseRegistrationScore(total);
  return {
    score,
    isSpam: score >= settings.thresholds.spam,
    isHam: score <= settings.thresholds.ham,
    checks,
    notes,
    isEmailAllowListed,
    allowListSuffix,
  };
}
