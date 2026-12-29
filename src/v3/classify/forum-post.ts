/**
 * v3/classify/forum-post.ts — the `forum-post` kind: a topic or a reply.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/forum-post`). `comment`, with a title, BBCode and thread
 * context. The title is folded into the fields, so links and phrases in it are scored.
 */

import { thresholds } from '../../scoring/config.js';
import type { KindSpec } from '../kinds.js';
import { CLIENT_SCHEMA, FIELDS_SCHEMA, REFERENCE_SCHEMA, textSchema } from '../schema-parts.js';
import {
  CONTENT_AUTHOR_SCHEMA,
  CONTENT_BODY_LIMIT_BYTES,
  CONTENT_POLICY,
  CONTENT_POLICY_SCHEMA,
  CONTENT_SIGNALS,
  CONTENT_SIGNALS_SCHEMA,
  SITE_ID_SCHEMA,
  createContentKindHandler,
} from './comment.js';

export const FORUM_POST_KIND = 'forum-post';
export const FORUM_POST_PROFILE = 'forum-post@1';

/** The request schema, validated by the route and served by `GET /v3/kinds/forum-post`. */
export const FORUM_POST_SCHEMA = {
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
        title: textSchema(1024),
        format: { enum: ['text', 'html', 'markdown', 'bbcode'] },
      },
    },
    context: {
      type: 'object',
      properties: {
        forum: textSchema(256),
        threadId: SITE_ID_SCHEMA,
        isNewThread: { type: 'boolean' },
        postUrl: textSchema(2048),
      },
    },
    fields: FIELDS_SCHEMA,
    signals: CONTENT_SIGNALS_SCHEMA,
    policy: CONTENT_POLICY_SCHEMA,
  },
} as const;

/** The spec served at `GET /v3/kinds/forum-post`. */
export const FORUM_POST_SPEC: KindSpec = {
  kind: FORUM_POST_KIND,
  specVersion: 1,
  title: 'Forum post',
  description:
    'A forum topic or reply. Scored by the contact-message rules, with the title and markup reduced to text.',
  requestSchema: FORUM_POST_SCHEMA,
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

/** The `forum-post` kind. */
export const FORUM_POST_HANDLER = createContentKindHandler(
  FORUM_POST_SPEC,
  FORUM_POST_PROFILE,
  'classify-forum-post',
);
