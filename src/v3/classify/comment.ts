/**
 * v3/classify/comment.ts — the `comment` kind, and the parts `forum-post` shares with it.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/comment`). Scored by the legacy content pipeline, as
 * `contact-message` is. The author's URL is folded into the fields, markup is reduced to text, and
 * `policy.allowLinks` waives the flat score for unlisted hosts in the body.
 */

import { thresholds } from '../../scoring/config.js';
import type { KindSignal, KindSpec } from '../kinds.js';
import {
  ALLOW_LINKS_SCHEMA,
  CLIENT_SCHEMA,
  COUNT_SCHEMA,
  COUNTRY_RESTRICTION_SCHEMA,
  FIELDS_SCHEMA,
  FORCE_SPAM_SCHEMA,
  REFERENCE_SCHEMA,
  SCRIPT_RESTRICTION_SCHEMA,
  textSchema,
  type ClientPart,
  type ContentPolicyPart,
} from '../schema-parts.js';
import type { KindHandler } from './handler.js';
import { ignoredKeyNotes } from './ignored-keys.js';
import { toScorableText, type BodyFormat } from './markup.js';
import { buildMessageCheckInput, classifyWithMessagePipeline } from './message-pipeline.js';

export const COMMENT_KIND = 'comment';
export const COMMENT_PROFILE = 'comment@1';

/** Legacy's body cap, as `contact-message`. */
export const CONTENT_BODY_LIMIT_BYTES = 100 * 1024;

/** The field names the comment and forum-post author and title are folded in under. */
export const CONTENT_FOLDED_FIELD_NAMES = {
  name: 'author.name',
  email: 'author.email',
  url: 'author.url',
  title: 'content.title',
} as const;

/** An id from the site's own database: WordPress sends integers, other software strings. */
export const SITE_ID_SCHEMA = {
  type: ['string', 'integer'],
  minLength: 1,
  maxLength: 128,
  minimum: 0,
} as const;

/** A URL the caller knows, stored and never scored. */
const URL_SCHEMA = textSchema(2048);

/** The author of a comment or forum post. */
export const CONTENT_AUTHOR_SCHEMA = {
  type: 'object',
  properties: { name: textSchema(256), email: textSchema(320), url: textSchema(2048) },
} as const;

/** The signals comments and forum posts accept. */
export const CONTENT_SIGNALS_SCHEMA = {
  type: 'object',
  properties: {
    forceSpam: FORCE_SPAM_SCHEMA,
    isLoggedIn: { type: 'boolean' },
    priorApprovedCount: COUNT_SCHEMA,
    accountAgeDays: COUNT_SCHEMA,
    secondsToSubmit: COUNT_SCHEMA,
  },
} as const;

/** The policy keys comments and forum posts honour. */
export const CONTENT_POLICY_SCHEMA = {
  type: 'object',
  properties: {
    countryRestriction: COUNTRY_RESTRICTION_SCHEMA,
    scriptRestriction: SCRIPT_RESTRICTION_SCHEMA,
    allowLinks: ALLOW_LINKS_SCHEMA,
  },
} as const;

const STORED_NOT_SCORED = 'Stored, not yet scored.';

/** The signal list both kinds publish. */
export const CONTENT_SIGNALS: KindSignal[] = [
  {
    name: 'forceSpam',
    type: 'boolean',
    description:
      'The caller already knows this is spam, for example from a honeypot. Forces a spam verdict.',
  },
  {
    name: 'isLoggedIn',
    type: 'boolean',
    description: `The author was logged in. ${STORED_NOT_SCORED}`,
  },
  {
    name: 'priorApprovedCount',
    type: 'integer',
    description: `How many of this author's earlier posts the site approved. ${STORED_NOT_SCORED}`,
  },
  {
    name: 'accountAgeDays',
    type: 'integer',
    description: `The age of the author's account, in days. ${STORED_NOT_SCORED}`,
  },
  {
    name: 'secondsToSubmit',
    type: 'integer',
    description: `Seconds from the form loading to its submission. ${STORED_NOT_SCORED}`,
  },
];

/** The policy keys both kinds publish. */
export const CONTENT_POLICY = ['countryRestriction', 'scriptRestriction', 'allowLinks'];

/** The request schema, validated by the route and served by `GET /v3/kinds/comment`. */
export const COMMENT_SCHEMA = {
  type: 'object',
  required: ['content'],
  properties: {
    reference: REFERENCE_SCHEMA,
    client: CLIENT_SCHEMA,
    author: CONTENT_AUTHOR_SCHEMA,
    content: {
      type: 'object',
      required: ['body'],
      properties: {
        body: { type: 'string' },
        format: { enum: ['text', 'html', 'markdown'] },
      },
    },
    context: {
      type: 'object',
      properties: { postUrl: URL_SCHEMA, postTitle: textSchema(1024), parentId: SITE_ID_SCHEMA },
    },
    fields: FIELDS_SCHEMA,
    signals: CONTENT_SIGNALS_SCHEMA,
    policy: CONTENT_POLICY_SCHEMA,
  },
} as const;

/** The keys comments and forum posts have in common, after validation. */
export interface ContentKindRequest {
  reference?: string;
  client?: ClientPart;
  author?: { name?: string; email?: string; url?: string };
  content: { body: string; format?: BodyFormat; title?: string };
  fields?: Record<string, unknown>;
  signals?: { forceSpam?: boolean };
  policy?: ContentPolicyPart;
}

/** A content kind scored by the legacy pipeline from a `ContentKindRequest`. */
export function createContentKindHandler(
  spec: KindSpec,
  profile: string,
  callType: KindHandler['callType'],
): KindHandler {
  return {
    spec,
    profile,
    callType,
    async classify(body, context) {
      const request = body as ContentKindRequest;
      const notes = ignoredKeyNotes(spec.requestSchema, request);
      const input = buildMessageCheckInput(
        {
          body: toScorableText(request.content.body, request.content.format ?? 'text'),
          folded: [
            [CONTENT_FOLDED_FIELD_NAMES.name, request.author?.name],
            [CONTENT_FOLDED_FIELD_NAMES.email, request.author?.email],
            [CONTENT_FOLDED_FIELD_NAMES.url, request.author?.url],
            [CONTENT_FOLDED_FIELD_NAMES.title, request.content.title],
          ],
          fields: request.fields,
          forceSpam: request.signals?.forceSpam === true,
          clientIp: request.client?.ip,
          policy: request.policy,
        },
        notes,
      );
      return classifyWithMessagePipeline(input, notes, context);
    },
  };
}

/** The spec served at `GET /v3/kinds/comment`. */
export const COMMENT_SPEC: KindSpec = {
  kind: COMMENT_KIND,
  specVersion: 1,
  title: 'Comment',
  description:
    'A public reply to a post on a website. Scored by the contact-message rules, with markup reduced to text.',
  requestSchema: COMMENT_SCHEMA,
  signals: CONTENT_SIGNALS,
  policy: CONTENT_POLICY,
  thresholds: { ham: thresholds.ham, spam: thresholds.spam },
  bodyLimitBytes: CONTENT_BODY_LIMIT_BYTES,
  spamEvent: 'spam',
  guidance: {
    ham: 'Publish.',
    neutral: 'Hold for moderation.',
    spam: 'Reject, or file as spam.',
  },
};

/** The `comment` kind. */
export const COMMENT_HANDLER = createContentKindHandler(
  COMMENT_SPEC,
  COMMENT_PROFILE,
  'classify-comment',
);
