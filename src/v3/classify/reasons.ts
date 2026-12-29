/**
 * v3/classify/reasons.ts — legacy classifier scores as v3 reason codes.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/contact-message`). A reason names a category, never a
 * rule, pattern or matched value; the rule-level detail stays in the stored classification.
 */

import type { ClassifierResult } from '../../scoring/classifiers/types.js';

/** One entry in a classification's `reasons`. */
export interface Reason {
  code: string;
  /** The contribution to `score`; null for a kind with no score (`ip`). */
  score: number | null;
  message: string;
}

/** A reason category's code, with one message for a positive score and one for a negative score. */
export interface ReasonCategory {
  code: string;
  spam: string;
  clean: string;
}

/** The message for a negative score in a category with no wording of its own. */
const CLEAN_FALLBACK = 'This check points away from spam';

/** The category each legacy classifier reports under, keyed by its slug. */
export const REASON_CATEGORIES: Readonly<Record<string, ReasonCategory>> = {
  'sanity-checker': {
    code: 'content.sanity',
    spam: 'The message is empty, malformed or in a restricted script',
    clean: CLEAN_FALLBACK,
  },
  'hints-processor': {
    code: 'signals.force-spam',
    spam: 'The caller marked this as spam',
    clean: CLEAN_FALLBACK,
  },
  'phrase-scanner': {
    code: 'content.phrases',
    spam: 'Contains phrases common in spam',
    clean: 'Contains no phrases common in spam',
  },
  'opening-phrase-scanner': {
    code: 'content.opening-phrase',
    spam: 'Opens with a phrase common in spam',
    clean: CLEAN_FALLBACK,
  },
  'word-scanner': {
    code: 'content.words',
    spam: 'Contains words common in spam',
    clean: 'Its words make spam less likely',
  },
  'whole-message-checker': {
    code: 'content.known-message',
    spam: 'Matches a known spam message',
    clean: CLEAN_FALLBACK,
  },
  'url-scanner': {
    code: 'content.links',
    spam: 'Links to suspicious web hosts',
    clean: 'Contains no links to suspicious web hosts',
  },
  'sender-ip-reputation': {
    code: 'client.reputation',
    spam: "The client's IP address has a poor reputation or is from a restricted country",
    clean: "The client's IP address has a good reputation",
  },
  'suspicious-email-address-scanner': {
    code: 'author.email',
    spam: 'An email address looks suspicious',
    clean: CLEAN_FALLBACK,
  },
  'regex-tester': {
    code: 'content.patterns',
    spam: 'Matches patterns common in spam',
    clean: CLEAN_FALLBACK,
  },
  'bad-fields': {
    code: 'fields.known-value',
    spam: 'A field holds a value known from spam',
    clean: CLEAN_FALLBACK,
  },
};

/** The reason for operator-blocked email addresses, scored outside the legacy classifiers. */
export const BLOCKED_EMAIL_REASON = {
  code: 'email.blocked',
  message: 'Contains an email address blocked for spam',
} as const;

/** The fallback for a classifier with no category, so a new one is never silently dropped. */
const UNCATEGORISED: ReasonCategory = {
  code: 'other',
  spam: 'Another check raised the score',
  clean: CLEAN_FALLBACK,
};

/** The category a classifier reports under; own keys only, so `constructor` is not a slug. */
export function categoryFor(slug: string): ReasonCategory {
  const category = Object.hasOwn(REASON_CATEGORIES, slug) ? REASON_CATEGORIES[slug] : undefined;
  return category ?? UNCATEGORISED;
}

/** One reason per classifier that moved the score, in registration order, worded by sign. */
export function reasonsFrom(classifiers: Record<string, ClassifierResult>): Reason[] {
  const reasons: Reason[] = [];

  for (const [slug, result] of Object.entries(classifiers)) {
    if (result.score === 0) {
      continue;
    }
    const category = categoryFor(slug);
    const message = result.score > 0 ? category.spam : category.clean;
    reasons.push({ code: category.code, score: result.score, message });
  }

  return reasons;
}
