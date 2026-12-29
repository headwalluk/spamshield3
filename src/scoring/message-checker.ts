/**
 * scoring/message-checker.ts — runs the classifiers and turns their scores into a verdict.
 *
 * ⚠ Registration order, each rounding step and the inclusive thresholds are all part of the score. See
 * `docs/parity.md` (*Scoring traps*).
 */

import { createBadFieldsChecker } from './classifiers/bad-fields.js';
import { createHintsProcessor } from './classifiers/hints-processor.js';
import { createOpeningPhraseScanner } from './classifiers/opening-phrase-scanner.js';
import { createPhraseScanner } from './classifiers/phrase-scanner.js';
import { createRegexTester } from './classifiers/regex-tester.js';
import { createSanityChecker } from './classifiers/sanity-checker.js';
import { createSenderIpReputation } from './classifiers/sender-ip-reputation.js';
import { createSuspiciousEmailAddressScanner } from './classifiers/suspicious-email-address-scanner.js';
import type {
  Classifier,
  ClassifierResult,
  CountryRestriction,
  ScoringMessage,
  ScriptRestriction,
  Sender,
} from './classifiers/types.js';

import { createUrlScanner } from './classifiers/url-scanner.js';
import { createWholeMessageChecker } from './classifiers/whole-message-checker.js';
import { createWordScanner } from './classifiers/word-scanner.js';
import { thresholds } from './config.js';
import type { ReputationEngine } from '../reputation/engine.js';
import type { Lookups } from './lookups.js';
import { tokenise, type TokenisedMessage } from './tokeniser.js';

/** Re-exported so callers need only one import for the pipeline's output shape. */
export type { Sender };

/** The reputation classifier's slug. */
export const SENDER_IP_REPUTATION_SLUG = 'sender-ip-reputation';

/**
 * ss2 derives a classifier's slug from its display name, so the two can never
 * drift apart. Reproduced so the registry below can assert that each ported
 * classifier's own `slug` still matches the name ss2 registered it under — a
 * typo in either becomes a boot-time failure instead of a corpus mismatch.
 */
export function deriveSlug(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-zA-Z0-9]/g, '-');
}

/**
 * One classifier in the registry. Only the classifier itself affects scoring; the rest is for
 * `GET /status` and `GET /message`.
 */
export interface ClassifierRegistration {
  readonly slug: string;
  readonly name: string;
  readonly tier: number;
  readonly isEnabled: boolean;
  readonly canBeBypassed: boolean;
  readonly description: string;
  readonly classifier: Classifier;
}

/**
 * Stands in for the reputation classifier in the parity tools, and scores nothing.
 *
 * ⚠ Reported in `pendingClassifiers`, and the server refuses to start with one, because known spammers
 * would go unscored.
 */
function createPendingReputationPlaceholder(): Classifier {
  return {
    slug: SENDER_IP_REPUTATION_SLUG,
    scan(): void {
      // Scores nothing, on purpose.
    },
  };
}

export interface RegistryOptions {
  /**
   * The reputation engine, which `sender-ip-reputation` queries. Supply this in
   * production — the classifier is the heaviest in the system and a registry
   * built without it **under-scores**.
   */
  reputation?: ReputationEngine;
  /**
   * An explicit `sender-ip-reputation` stand-in. Only for tests and parity
   * harnesses, where the corpus supplies its recorded score instead. Takes
   * precedence over `reputation`.
   */
  senderIpReputation?: Classifier;
}

export interface ClassifierRegistry {
  /** Registration order — the order keys are inserted and scores are summed. */
  readonly registrations: readonly ClassifierRegistration[];
  /**
   * Slugs occupied by a placeholder rather than a real implementation. Non-empty
   * means this registry under-scores and must not serve production traffic.
   */
  readonly pendingClassifiers: readonly string[];
}

/**
 * Build the registry in ss2's `init()` order.
 *
 * ⚠ The order below is copied from ss2 line for line and must not be tidied
 * into alphabetical or grouped order. It is the key order of the recorded
 * `classifiers` object and the summation order of the total.
 */
export function createClassifierRegistry(
  lookups: Lookups,
  options: RegistryOptions = {},
): ClassifierRegistry {
  const registrations: ClassifierRegistration[] = [];
  const pendingClassifiers: string[] = [];

  const register = (
    name: string,
    classifier: Classifier,
    tier: number,
    canBeBypassed: boolean,
    description: string,
  ): void => {
    const slug = deriveSlug(name);
    if (slug !== classifier.slug) {
      throw new Error(
        `Classifier slug mismatch: "${name}" derives "${slug}" but the ` +
          `classifier registers as "${classifier.slug}". The recorded output is ` +
          `keyed by these slugs, so they must agree.`,
      );
    }
    registrations.push({
      slug,
      name,
      tier,
      isEnabled: true,
      canBeBypassed,
      description,
      classifier,
    });
  };

  let senderIpReputation: Classifier;
  if (options.senderIpReputation) {
    senderIpReputation = options.senderIpReputation;
  } else if (options.reputation) {
    senderIpReputation = createSenderIpReputation(options.reputation);
  } else {
    senderIpReputation = createPendingReputationPlaceholder();
    pendingClassifiers.push(SENDER_IP_REPUTATION_SLUG);
  }

  // ── ss2 init() order — do not reorder ──────────────────────────────────────
  register(
    'Sanity checker',
    createSanityChecker(),
    1,
    false,
    'Quick sanity check of the message body',
  );
  register('Hints processor', createHintsProcessor(), 1, false, 'Process hints from the caller');
  register(
    'Phrase scanner',
    createPhraseScanner(lookups.badPhrases),
    1,
    false,
    'Scan the message body for known bad phrases',
  );
  register(
    'Opening phrase scanner',
    createOpeningPhraseScanner(lookups.badOpeningPhrases),
    1,
    false,
    'Check if the messages opens with a known bad phrase',
  );
  register(
    'Word scanner',
    createWordScanner(lookups.badWords),
    1,
    false,
    'Scan the message body for known bad words',
  );
  register(
    'Whole message checker',
    createWholeMessageChecker(lookups.badWholeMessages),
    1,
    false,
    // ⚠ ss2's description has a missing space ("listof"). Reproduced verbatim
    // because it is served by GET /status, so it is caller-visible output.
    'Match the message body against a listof known bad messages',
  );
  register(
    'URL scanner',
    createUrlScanner(lookups.badWebHosts, lookups.trustedWebHosts),
    1,
    true,
    'Scan the message body for known bad URLs',
  );
  register(
    'Sender IP reputation',
    senderIpReputation,
    1,
    true,
    "Check the sender's IP address reputation",
  );
  register(
    'Suspicious email address scanner',
    createSuspiciousEmailAddressScanner(lookups.badWebHosts),
    1,
    true,
    'Find email addresses that look unusual or suspicious',
  );
  register(
    'RegEx tester',
    createRegexTester(lookups.regexTests),
    1,
    true,
    'Scan for matches against various regular expressions',
  );
  register(
    'Bad Fields',
    createBadFieldsChecker(lookups.badFields),
    1,
    true,
    'Check message fields against a list of known bad values',
  );

  return { registrations, pendingClassifiers };
}

/**
 * ss2's `sanitiseScore` — 3 dp, half-up toward positive infinity.
 *
 * Kept as a faithful port with no guard of its own, so it stays a pure rounding
 * function that the harness can compare against ss2 directly. The non-finite
 * guard lives in the pipeline, at the two points ss2 calls this.
 */
export function sanitiseScore(score: number): number {
  return Math.round(score * 1000.0) / 1000.0;
}

/** ss2's `getClassification`. `>= spam` is tested before `<= ham`. */
export function getClassification(score: number): string {
  if (score >= thresholds.spam) {
    return 'Spam';
  }
  if (score <= thresholds.ham) {
    return 'Ham';
  }
  return 'Neutral';
}

/** ss2's `isSpam` — inclusive at the threshold. */
export function isSpam(score: number): boolean {
  return score >= thresholds.spam;
}

/** ss2's `isHam` — inclusive at the threshold. */
export function isHam(score: number): boolean {
  return score <= thresholds.ham;
}

/** ss2's `isHamOrSpam`. */
export function isHamOrSpam(score: number): boolean {
  return isSpam(score) || isHam(score);
}

/**
 * Turn every field value into a string: null becomes `''`, and anything else becomes JSON.
 *
 * ⚠ The result has no prototype, or a field named `__proto__` would be lost. See `docs/parity.md`
 * (*Prototype keys*).
 */
export function coerceFields(fields: Record<string, unknown>): Record<string, string> {
  const coerced: Record<string, string> = Object.create(null) as Record<string, string>;

  for (const fieldName of Object.keys(fields)) {
    const value = fields[fieldName];
    if (typeof value === 'string') {
      coerced[fieldName] = value;
    } else if (value === null || value === undefined) {
      coerced[fieldName] = '';
    } else {
      // `JSON.stringify` returns undefined for a function or a symbol; neither
      // can arrive over JSON, but the contract here is "always a string".
      coerced[fieldName] = JSON.stringify(value) ?? '';
    }
  }

  return coerced;
}

/**
 * The sender before the reputation lookup fills it in. The `??` values stay if it can't.
 *
 * ⚠ The key order is part of the `POST /message` response.
 */
export function createUnenrichedSender(ip: string | undefined): Sender {
  return {
    ip,
    country: '??',
    countryName: '??',
    continentName: '??',
    isHeavySpammer: false,
    isSpammer: false,
    isDataCenter: false,
    isAlwaysAllowed: false,
    isHardBlocked: false,
    isBadNetwork: false,
    trustedSource: null,
    asn: null,
    asnOrg: null,
    // ⚠ null = not assessed (no sender IP, or an invalid one). A real lookup
    // always yields a value; don't confuse "unknown" with a clean 1.0.
    reputation: {
      value: null,
      description: null,
      isOk: null,
    },
  };
}

/** The caller-supplied half of a scoring request — untrusted throughout. */
export interface MessageCheckInput {
  /** ss2 defaults an absent message to `''` rather than rejecting it. */
  message?: string;
  fields?: Record<string, unknown>;
  /** Carried into `sender.ip`; read by the reputation classifier. */
  ip?: string;
  countryRestriction?: CountryRestriction;
  scriptRestriction?: ScriptRestriction;
  /** v3 only; see `ScoringMessage.allowLinks`. */
  allowLinks?: boolean;
}

/** The licence the request authenticated against, as ss2's `res.locals.licence`. */
export interface MessageCheckLicence {
  /** ⚠ Accepted and ignored downstream — see `BadWordsLookup`. */
  language: string;
  clientHostName?: string;
}

/** ss2's `message.classification` — the verdict block, returned to the caller. */
export interface Classification {
  score: number;
  description: string | null;
  isSpam: boolean;
  isHam: boolean;
  hamThreshold: number;
  spamThreshold: number;
}

export interface MessageCheckResult {
  classification: Classification;
  /** Keyed by slug, in registration order. Serialised as the recorded output. */
  classifiers: Record<string, ClassifierResult>;
  notes: string[];
  sender: Sender;
  /** Always true. Kept because the legacy response includes it. */
  isIpLoggingEnabled: boolean;
  /**
   * ss3-only diagnostics: one entry per score that came back non-finite.
   *
   * ⚠ Never serialise this to the caller — it is not part of ss2's response
   * shape, and a non-empty array means an internal defect, not a property of the
   * message. Always empty in normal operation.
   */
  scoringDefects: string[];
  /**
   * The tokenised message, for the message log.
   *
   * ⚠ Never send this to the caller.
   */
  source: TokenisedMessage;
  /**
   * The field set after coercion — what was actually scored.
   *
   * ⚠ **Never serialise this to the caller** — ss2 deletes `message.fields`
   * before responding. It is returned here because `recent_messages` stores it,
   * and the log must record what was scored rather than what arrived.
   */
  fields: Record<string, string>;
}

/**
 * Replace a score that isn't a finite number with 0, and record the fault.
 *
 * ⚠ NaN fails both threshold checks, so one bad score would make any message Neutral.
 */
function guardScore(score: number, source: string, defects: string[]): number {
  if (Number.isFinite(score)) {
    return score;
  }
  defects.push(`${source} produced a non-finite score (${String(score)}); treated as 0`);
  return 0;
}

/**
 * Score one submission.
 *
 * @param bypassedClassifiers Slugs to skip. A skipped classifier has no key in the result.
 */
export async function checkMessage(
  registry: ClassifierRegistry,
  lookups: Lookups,
  input: MessageCheckInput,
  licence: MessageCheckLicence,
  bypassedClassifiers: readonly string[] = [],
): Promise<MessageCheckResult> {
  const source = tokenise(input.message ?? '', {
    caller: licence.clientHostName ?? '',
    salutations: lookups.salutations,
  });

  const message: ScoringMessage = {
    source,
    licence,
    // ⚠ Seeded here and **mutated by `sender-ip-reputation`**, which fills in
    // the country and the spammer flags. The '??' placeholders are ss2's and
    // survive when the address is absent or cannot be located.
    sender: createUnenrichedSender(input.ip),
    // ⚠ ss2 defaults an absent `fields` to `[]`, an array. Nothing observable
    // depends on that — every reader uses key iteration, and `fields` is
    // stripped from the response before it is sent — so `{}` is used here.
    fields: coerceFields(input.fields ?? {}),
    notes: [],
    countryRestriction: input.countryRestriction,
    scriptRestriction: input.scriptRestriction,
    allowLinks: input.allowLinks,
  };

  const { classification, classifiers, scoringDefects } = await scoreMessage(
    registry,
    message,
    bypassedClassifiers,
  );

  return {
    classification,
    classifiers,
    notes: message.notes,
    // The classifier may have enriched this in place.
    sender: message.sender,
    isIpLoggingEnabled: true,
    scoringDefects,
    source,
    fields: message.fields,
  };
}

/**
 * Run the classifiers on a message that is already tokenised, and total their scores.
 *
 * Separate from `checkMessage` so the recorded messages, which are stored tokenised, can be replayed.
 * ⚠ Adds to `message.notes`.
 */
export async function scoreMessage(
  registry: ClassifierRegistry,
  message: ScoringMessage,
  bypassedClassifiers: readonly string[] = [],
): Promise<{
  classification: Classification;
  classifiers: Record<string, ClassifierResult>;
  scoringDefects: string[];
}> {
  const classifiers: Record<string, ClassifierResult> = {};
  const pending: Promise<void>[] = [];

  for (const registration of registry.registrations) {
    if (registration.canBeBypassed && bypassedClassifiers.includes(registration.slug)) {
      continue;
    }

    // Seeded before the scan so the key order is registration order regardless
    // of the order the classifiers finish in.
    const result: ClassifierResult = { score: 0.0 };
    classifiers[registration.slug] = result;
    pending.push(Promise.resolve(registration.classifier.scan(message, result)));
  }

  await Promise.all(pending);

  const { classification, scoringDefects } = aggregate(classifiers);

  return { classification, classifiers, scoringDefects };
}

/**
 * Total a set of classifier results into a verdict. Separate so that recorded scores can be replayed.
 */
export function aggregate(classifiers: Record<string, ClassifierResult>): {
  classification: Classification;
  scoringDefects: string[];
} {
  const scoringDefects: string[] = [];

  let total = 0.0;
  for (const slug of Object.keys(classifiers)) {
    const result = classifiers[slug]!;
    result.score = sanitiseScore(guardScore(result.score, slug, scoringDefects));
    total += result.score;
  }

  total = sanitiseScore(guardScore(total, 'the score total', scoringDefects));

  return {
    classification: {
      score: total,
      description: getClassification(total),
      isSpam: isSpam(total),
      isHam: isHam(total),
      hamThreshold: thresholds.ham,
      spamThreshold: thresholds.spam,
    },
    scoringDefects,
  };
}
