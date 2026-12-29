/**
 * v3/classify/contact-message.ts — the `contact-message` kind: its schema, spec and adapter.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/contact-message`). The adapter maps a v3 request onto
 * the legacy pipeline's input, so the score is the one `POST /message` gives for the same message.
 */

import { thresholds } from '../../scoring/config.js';
import type { MessageCheckInput } from '../../scoring/message-checker.js';
import type { KindSpec } from '../kinds.js';
import {
  CLIENT_SCHEMA,
  COUNTRY_RESTRICTION_SCHEMA,
  FIELDS_SCHEMA,
  FORCE_SPAM_SCHEMA,
  REFERENCE_SCHEMA,
  SCRIPT_RESTRICTION_SCHEMA,
  textSchema,
  type ClientPart,
  type CountryRestrictionPart,
  type ScriptRestrictionPart,
} from '../schema-parts.js';
import type { KindHandler } from './handler.js';
import { ignoredKeyNotes } from './ignored-keys.js';
import { buildMessageCheckInput, classifyWithMessagePipeline } from './message-pipeline.js';

export const CONTACT_MESSAGE_KIND = 'contact-message';

/** The scoring profile, reported as `engine.profile`. Version 1 is the legacy registry, exactly. */
export const CONTACT_MESSAGE_PROFILE = 'contact-message@1';

/** Legacy's body cap. */
const BODY_LIMIT_BYTES = 100 * 1024;

/** The request schema, validated by the route and served by `GET /v3/kinds/contact-message`. */
export const CONTACT_MESSAGE_SCHEMA = {
  type: 'object',
  required: ['content'],
  properties: {
    reference: REFERENCE_SCHEMA,
    client: CLIENT_SCHEMA,
    author: {
      type: 'object',
      properties: { name: textSchema(256), email: textSchema(320) },
    },
    content: {
      type: 'object',
      required: ['body'],
      properties: { body: { type: 'string' }, subject: textSchema(1024) },
    },
    fields: FIELDS_SCHEMA,
    signals: { type: 'object', properties: { forceSpam: FORCE_SPAM_SCHEMA } },
    policy: {
      type: 'object',
      properties: {
        countryRestriction: COUNTRY_RESTRICTION_SCHEMA,
        scriptRestriction: SCRIPT_RESTRICTION_SCHEMA,
      },
    },
  },
} as const;

/** A request that has passed `CONTACT_MESSAGE_SCHEMA`. */
export interface ContactMessageRequest {
  reference?: string;
  client?: ClientPart;
  author?: { name?: string; email?: string };
  content: { body: string; subject?: string };
  fields?: Record<string, unknown>;
  signals?: { forceSpam?: boolean };
  policy?: {
    countryRestriction?: CountryRestrictionPart;
    scriptRestriction?: ScriptRestrictionPart;
  };
}

/** The spec served at `GET /v3/kinds/contact-message`. */
export const CONTACT_MESSAGE_SPEC: KindSpec = {
  kind: CONTACT_MESSAGE_KIND,
  specVersion: 1,
  title: 'Contact message',
  description:
    'A message sent through a contact form. Scored by the same rules as legacy POST /message.',
  requestSchema: CONTACT_MESSAGE_SCHEMA,
  signals: [
    {
      name: 'forceSpam',
      type: 'boolean',
      description:
        'The caller already knows this is spam, for example from a honeypot. Forces a spam verdict.',
    },
  ],
  policy: ['countryRestriction', 'scriptRestriction'],
  thresholds: { ham: thresholds.ham, spam: thresholds.spam },
  bodyLimitBytes: BODY_LIMIT_BYTES,
  spamEvent: 'spam',
  guidance: {
    ham: 'Deliver.',
    neutral: 'Deliver, flagged.',
    spam: 'Reject, or deliver to a spam folder.',
  },
};

/** The field names `author` and `content.subject` are folded in under. */
export const FOLDED_FIELD_NAMES = {
  name: 'author.name',
  email: 'author.email',
  subject: 'content.subject',
} as const;

/** The legacy pipeline input for a v3 request, and the notes the mapping produced. */
export function toMessageCheckInput(request: ContactMessageRequest): {
  input: MessageCheckInput;
  notes: string[];
} {
  const notes = ignoredKeyNotes(CONTACT_MESSAGE_SCHEMA, request);
  const policy = request.policy;

  const input = buildMessageCheckInput(
    {
      body: request.content.body,
      folded: [
        [FOLDED_FIELD_NAMES.name, request.author?.name],
        [FOLDED_FIELD_NAMES.email, request.author?.email],
        [FOLDED_FIELD_NAMES.subject, request.content.subject],
      ],
      fields: request.fields,
      forceSpam: request.signals?.forceSpam === true,
      clientIp: request.client?.ip,
      // Only the keys this kind's schema names; anything else was noted as ignored.
      policy: {
        ...(policy?.countryRestriction ? { countryRestriction: policy.countryRestriction } : {}),
        ...(policy?.scriptRestriction ? { scriptRestriction: policy.scriptRestriction } : {}),
      },
    },
    notes,
  );

  return { input, notes };
}

/** The `contact-message` kind. */
export const CONTACT_MESSAGE_HANDLER: KindHandler = {
  spec: CONTACT_MESSAGE_SPEC,
  profile: CONTACT_MESSAGE_PROFILE,
  callType: 'classify-message',
  async classify(body, context) {
    const { input, notes } = toMessageCheckInput(body as ContactMessageRequest);
    return classifyWithMessagePipeline(input, notes, context);
  },
};
