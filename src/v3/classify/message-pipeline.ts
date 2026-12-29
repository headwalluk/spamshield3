/**
 * v3/classify/message-pipeline.ts — the content kinds' path onto the legacy message pipeline.
 *
 * See `docs/api-v3.md` (*Routes*). Text the kind names (author, subject, title) is folded into the
 * field set, so legacy's scanners see it exactly as they see a contact form's fields. Blocked email
 * addresses are scored after the legacy pipeline, so legacy's own result is unchanged.
 */

import { scanBlockedEmails } from '../../scoring/blocked-emails.js';
import { HINTS_FIELD_NAME } from '../../scoring/classifiers/hints-processor.js';
import { thresholds } from '../../scoring/config.js';
import {
  checkMessage,
  coerceFields,
  isHam,
  isSpam,
  sanitiseScore,
  type MessageCheckInput,
} from '../../scoring/message-checker.js';
import type { Verdict } from '../classifications.js';
import { ipProfileFrom } from '../ip-profile.js';
import { SCRIPT_SLUGS, type ContentPolicyPart } from '../schema-parts.js';
import type { ClassifyContext, KindResult } from './handler.js';
import { BLOCKED_EMAIL_REASON, reasonsFrom } from './reasons.js';

/** A content request, reduced to what the legacy pipeline reads. */
export interface ContentMessage {
  body: string;
  /** Field name → value for the text the kind names, in fold order. Undefined values are skipped. */
  folded: ReadonlyArray<readonly [string, string | undefined]>;
  fields: Record<string, unknown> | undefined;
  forceSpam: boolean;
  clientIp: string | undefined;
  policy: ContentPolicyPart | undefined;
}

/** The v3 verdict for a score, testing spam first as legacy does. */
export function verdictFor(score: number): Verdict {
  let verdict: Verdict = 'neutral';
  if (isSpam(score)) {
    verdict = 'spam';
  } else if (isHam(score)) {
    verdict = 'ham';
  }
  return verdict;
}

/** The thresholds for the scripts the sanity checker knows; the rest were noted as ignored. */
function knownScriptThresholds(restriction: Record<string, unknown>): Record<string, number> {
  const known: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const slug of SCRIPT_SLUGS) {
    const threshold = restriction[slug];
    if (typeof threshold === 'number') {
      known[slug] = threshold;
    }
  }
  return known;
}

/** The legacy pipeline input for a content message, adding to `notes` as it maps. */
export function buildMessageCheckInput(
  message: ContentMessage,
  notes: string[],
): MessageCheckInput {
  const fields: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

  for (const [fieldName, value] of message.folded) {
    if (value !== undefined) {
      fields[fieldName] = value;
    }
  }

  for (const [fieldName, value] of Object.entries(message.fields ?? {})) {
    if (fieldName === HINTS_FIELD_NAME) {
      notes.push(`Ignored fields.${HINTS_FIELD_NAME}: send signals.forceSpam instead`);
      continue;
    }
    if (Object.hasOwn(fields, fieldName)) {
      notes.push(`Ignored fields.${fieldName}: the name is used by author or content`);
      continue;
    }
    fields[fieldName] = value;
  }

  // The legacy hints processor reads this one reserved field.
  if (message.forceSpam) {
    fields[HINTS_FIELD_NAME] = 'force-to-spam';
  }

  if (message.clientIp === undefined) {
    notes.push('No client.ip was sent, so IP reputation was not checked');
  }

  const policy = message.policy ?? {};
  return {
    message: message.body,
    fields,
    ...(message.clientIp !== undefined ? { ip: message.clientIp } : {}),
    ...(policy.countryRestriction
      ? {
          countryRestriction: {
            mode: policy.countryRestriction.mode,
            countryCodes: [...policy.countryRestriction.countryCodes],
          },
        }
      : {}),
    ...(policy.scriptRestriction
      ? { scriptRestriction: knownScriptThresholds(policy.scriptRestriction) }
      : {}),
    ...(policy.allowLinks === true ? { allowLinks: true } : {}),
  };
}

/** Score a mapped content message through the legacy pipeline and shape the result for v3. */
export async function classifyWithMessagePipeline(
  input: MessageCheckInput,
  notes: string[],
  context: ClassifyContext,
): Promise<KindResult> {
  // Throws to the /v3 error handler, which answers 500: an unscored message is never ham.
  const result = await checkMessage(context.classifiers, context.lookups, input, {
    language: context.licence.language ?? '',
    clientHostName: context.licence.clientHostName,
  });

  const blockedEmails = scanBlockedEmails(
    [input.message ?? '', ...Object.values(coerceFields(input.fields ?? {}))],
    context.lookups.blockedEmails,
  );
  const blockedScore = sanitiseScore(blockedEmails.score);
  const score = sanitiseScore(result.classification.score + blockedScore);
  const reasons = reasonsFrom(result.classifiers);
  if (blockedScore !== 0) {
    reasons.push({ ...BLOCKED_EMAIL_REASON, score: blockedScore });
  }

  return {
    score,
    verdict: verdictFor(score),
    thresholds: { ham: thresholds.ham, spam: thresholds.spam },
    reasons,
    client: ipProfileFrom(result.sender),
    clientIp: input.ip ?? null,
    isTrustedClient: result.sender.trustedSource !== null,
    detail: { classifiers: result.classifiers, blockedEmails, notes: result.notes },
    notes,
    scoringDefects: result.scoringDefects,
  };
}
