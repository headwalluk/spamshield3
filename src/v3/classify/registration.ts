/**
 * v3/classify/registration.ts — the `registration` kind: a new user account being created.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/registration`). Scored by `registration@1`
 * (`src/scoring/registration.ts`), not the message pipeline. There is never a password key:
 * one sent anyway is neither scored nor stored.
 */

import ipaddr from 'ipaddr.js';
import { registration as registrationSettings } from '../../scoring/config.js';
import { HINTS_FIELD_NAME } from '../../scoring/classifiers/hints-processor.js';
import { coerceFields } from '../../scoring/message-checker.js';
import {
  isNonPublicAddress,
  scoreRegistration,
  type RegistrationCheckResult,
  type RegistrationCheckSlug,
  type RegistrationInput,
  type RegistrationScore,
} from '../../scoring/registration.js';
import type { Verdict } from '../classifications.js';
import type { KindSpec } from '../kinds.js';
import {
  CLIENT_SCHEMA,
  COUNTRY_RESTRICTION_SCHEMA,
  FIELDS_SCHEMA,
  FORCE_SPAM_SCHEMA,
  REFERENCE_SCHEMA,
  textSchema,
  type ClientPart,
  type CountryRestrictionPart,
} from '../schema-parts.js';
import { ipProfileFromReputation } from './ip.js';
import type { KindHandler } from './handler.js';
import { ignoredKeyNotes } from './ignored-keys.js';
import { PASSWORD_KEY } from './password-keys.js';
import { BLOCKED_EMAIL_REASON, type Reason } from './reasons.js';

export const REGISTRATION_KIND = 'registration';
export const REGISTRATION_PROFILE = 'registration@1';

/** The most `policy.emailAllowList` entries accepted. */
export const EMAIL_ALLOW_LIST_LIMIT = 100;

/** Registrations are small; this leaves room for a full `fields` set. */
const BODY_LIMIT_BYTES = 32 * 1024;

/** The address check: one `@` with text either side, no inner whitespace, 254 at most. */
const EMAIL_SCHEMA = {
  type: 'string',
  maxLength: 254,
  pattern: '^\\s*[^\\s@]+@[^\\s@]+\\s*$',
} as const;

/** The request schema, validated by the route and served by `GET /v3/kinds/registration`. */
export const REGISTRATION_SCHEMA = {
  type: 'object',
  required: ['client', 'author'],
  properties: {
    reference: REFERENCE_SCHEMA,
    client: { ...CLIENT_SCHEMA, required: ['ip'] },
    author: {
      type: 'object',
      required: ['email'],
      properties: {
        email: EMAIL_SCHEMA,
        username: textSchema(256),
        firstName: textSchema(256),
        lastName: textSchema(256),
        displayName: textSchema(256),
        phone: textSchema(64),
        website: textSchema(2048),
      },
    },
    fields: FIELDS_SCHEMA,
    signals: { type: 'object', properties: { forceSpam: FORCE_SPAM_SCHEMA } },
    policy: {
      type: 'object',
      properties: {
        countryRestriction: COUNTRY_RESTRICTION_SCHEMA,
        blockDataCenters: { type: 'boolean' },
        emailAllowList: {
          type: 'array',
          maxItems: EMAIL_ALLOW_LIST_LIMIT,
          items: { type: 'string', maxLength: 253 },
        },
      },
    },
  },
} as const;

/** A request that has passed `REGISTRATION_SCHEMA`. */
export interface RegistrationRequest {
  reference?: string;
  client: ClientPart & { ip: string };
  author: {
    email: string;
    username?: string;
    firstName?: string;
    lastName?: string;
    displayName?: string;
    phone?: string;
    website?: string;
  };
  fields?: Record<string, unknown>;
  signals?: { forceSpam?: boolean };
  policy?: {
    countryRestriction?: CountryRestrictionPart;
    blockDataCenters?: boolean;
    emailAllowList?: string[];
  };
}

/** The spec served at `GET /v3/kinds/registration`. */
export const REGISTRATION_SPEC: KindSpec = {
  kind: REGISTRATION_KIND,
  specVersion: 1,
  title: 'Registration',
  description:
    'A new user account being created. Scored on the email address, the client IP and the username. Never send a password.',
  requestSchema: REGISTRATION_SCHEMA,
  signals: [
    {
      name: 'forceSpam',
      type: 'boolean',
      description:
        'The caller already knows this is spam, for example from a honeypot. Forces a spam verdict.',
    },
  ],
  policy: ['countryRestriction', 'blockDataCenters', 'emailAllowList'],
  thresholds: {
    ham: registrationSettings.thresholds.ham,
    spam: registrationSettings.thresholds.spam,
  },
  bodyLimitBytes: BODY_LIMIT_BYTES,
  spamEvent: 'spam',
  guidance: {
    ham: 'Create the account.',
    neutral: 'Create the account, but verify the email address or hold it for approval.',
    spam: 'Refuse the registration.',
  },
};

/** The `author` keys stored but not scored by `registration@1`, for the published spec. */
export const REGISTRATION_UNSCORED_AUTHOR_KEYS = [
  'firstName',
  'lastName',
  'displayName',
  'phone',
  'website',
] as const;

/** The public wording of each check that moved the score. */
const REASON_WORDING: Readonly<Record<RegistrationCheckSlug, { code: string; message: string }>> = {
  'email-rules': {
    code: 'author.email',
    message: 'The email address matches a pattern common in spam',
  },
  'email-heuristics': {
    code: 'author.email-heuristics',
    message:
      "The email address has unusual characters, a poorly regarded domain or a blocked country's domain",
  },
  'ip-reputation': {
    code: 'client.reputation',
    message:
      "The client's IP address has a poor reputation, is in a data centre or is from a restricted country",
  },
  fields: { code: 'fields.known-value', message: 'A field holds a value known from spam' },
  username: {
    code: 'author.username',
    message: 'The username matches a pattern common in spam',
  },
  hints: { code: 'signals.force-spam', message: 'The caller marked this as spam' },
  'blocked-email': BLOCKED_EMAIL_REASON,
};

const UNDELIVERABLE_MESSAGE = 'The email address cannot receive mail';

/** One reason per check that moved the score, in check order. */
export function registrationReasons(
  checks: Readonly<Record<RegistrationCheckSlug, RegistrationCheckResult>>,
): Reason[] {
  const reasons: Reason[] = [];
  for (const [slug, result] of Object.entries(checks) as Array<
    [RegistrationCheckSlug, RegistrationCheckResult]
  >) {
    if (result.score === 0) {
      continue;
    }
    const wording = REASON_WORDING[slug];
    const message =
      slug === 'email-rules' && result.scoredPurpose === 'validity'
        ? UNDELIVERABLE_MESSAGE
        : wording.message;
    reasons.push({ code: wording.code, score: result.score, message });
  }
  return reasons;
}

/** The verdict for a score, testing spam first. */
function verdictFor(score: RegistrationScore): Verdict {
  let verdict: Verdict = 'neutral';
  if (score.isSpam) {
    verdict = 'spam';
  } else if (score.isHam) {
    verdict = 'ham';
  }
  return verdict;
}

/** The scorer's input for a validated request, adding to `notes` as it maps. */
export function toRegistrationInput(
  request: RegistrationRequest,
  notes: string[],
): { input: RegistrationInput; clientIp: string } {
  const clientIp = ipaddr.process(request.client.ip).toString();
  const formFields: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const [fieldName, value] of Object.entries(request.fields ?? {})) {
    if (fieldName === HINTS_FIELD_NAME) {
      notes.push(
        `Ignored fields.${HINTS_FIELD_NAME}: send signals.forceSpam or policy.blockDataCenters instead`,
      );
      continue;
    }
    // Noted by the route, which also keeps it out of storage.
    if (PASSWORD_KEY.test(fieldName)) {
      continue;
    }
    formFields[fieldName] = value;
  }

  const allowList = request.policy?.emailAllowList ?? [];
  // An empty suffix would match every address, and one with an @ can never be a domain suffix.
  const usableSuffixes = allowList
    .filter((entry) => entry.trim() !== '' && !entry.includes('@'))
    .map((entry) => entry.trim().toLowerCase());
  const ignoredCount = allowList.length - usableSuffixes.length;
  if (ignoredCount > 0) {
    notes.push(
      `Ignored ${ignoredCount} policy.emailAllowList ${ignoredCount === 1 ? 'entry' : 'entries'}: empty or containing @`,
    );
  }

  const username = request.author.username?.trim();
  const restriction = request.policy?.countryRestriction;

  return {
    clientIp,
    input: {
      emailAddress: request.author.email.trim().toLowerCase(),
      isClientIpPrivate: isNonPublicAddress(clientIp),
      username: username === undefined || username === '' ? undefined : username,
      fields: coerceFields(formFields),
      forceSpam: request.signals?.forceSpam === true,
      blockDataCenters: request.policy?.blockDataCenters === true,
      countryRestriction: restriction
        ? { mode: restriction.mode, countryCodes: [...restriction.countryCodes] }
        : null,
      emailAllowList: usableSuffixes,
    },
  };
}

/** The `registration` kind. */
export const REGISTRATION_HANDLER: KindHandler = {
  spec: REGISTRATION_SPEC,
  profile: REGISTRATION_PROFILE,
  callType: 'classify-registration',
  async classify(body, context) {
    if (context.reputation === null) {
      throw new Error('classify/registration needs the reputation engine');
    }
    const request = body as RegistrationRequest;
    const notes = ignoredKeyNotes(REGISTRATION_SCHEMA, request);
    const { input, clientIp } = toRegistrationInput(request, notes);

    // Throws to the /v3 error handler, which answers 500: an unscored registration is never ham.
    const reputation = await context.reputation.getIpAddressReputation(
      clientIp,
      context.licence.id,
    );
    const score = scoreRegistration(input, reputation, context.lookups);

    if (input.isClientIpPrivate) {
      notes.push('client.ip is a private or loopback address, so it has no reputation or country');
    }

    return {
      score: score.score,
      verdict: verdictFor(score),
      thresholds: {
        ham: registrationSettings.thresholds.ham,
        spam: registrationSettings.thresholds.spam,
      },
      reasons: registrationReasons(score.checks),
      client: ipProfileFromReputation(clientIp, reputation),
      clientIp,
      isTrustedClient: reputation.trustedSource !== null,
      detail: {
        checks: score.checks,
        notes: score.notes,
        allowListSuffix: score.allowListSuffix,
        isClientIpPrivate: input.isClientIpPrivate,
        unscoredAuthorKeys: REGISTRATION_UNSCORED_AUTHOR_KEYS.filter((key) =>
          Object.hasOwn(request.author, key),
        ),
      },
      notes,
      scoringDefects: Number.isFinite(score.score) ? [] : [`registration score ${score.score}`],
      blocks: { emailAddress: { isAllowListed: score.isEmailAllowListed } },
    };
  },
};
