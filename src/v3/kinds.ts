/**
 * v3/kinds.ts — the registry of classify kinds and their published specs.
 *
 * See `docs/api-v3.md` (`GET /v3/kinds/{kind}`). A kind joins `KIND_SPECS` when its route ships;
 * until then it is absent, not disabled.
 */

import type { IpLogEventType } from '../reputation/events.js';
import { COMMENT_HANDLER } from './classify/comment.js';
import { CONTACT_MESSAGE_HANDLER } from './classify/contact-message.js';
import { FORUM_POST_HANDLER } from './classify/forum-post.js';
import type { KindHandler } from './classify/handler.js';
import { IP_SPEC } from './classify/ip.js';
import { REGISTRATION_HANDLER } from './classify/registration.js';

/** One signal a kind accepts in `signals`. */
export interface KindSignal {
  name: string;
  type: 'boolean' | 'integer' | 'number' | 'string';
  description: string;
}

/** What each verdict should mean to a client, for this kind. */
export interface KindGuidance {
  ham: string;
  neutral: string;
  spam: string;
}

/** The spec served at `GET /v3/kinds/{kind}`. */
export interface KindSpec {
  kind: string;
  specVersion: number;
  title: string;
  description: string;
  /** The JSON Schema the route validates against, served as-is. */
  requestSchema: Record<string, unknown>;
  signals: KindSignal[];
  policy: string[];
  thresholds: { ham: number; spam: number } | null;
  bodyLimitBytes: number;
  /** The reputation event a spam verdict writes, or null for lookups. */
  spamEvent: IpLogEventType | null;
  guidance: KindGuidance;
}

/** Every kind scored through `POST /v3/classify/{kind}` and stored as a classification. */
export const KIND_HANDLERS: readonly KindHandler[] = [
  CONTACT_MESSAGE_HANDLER,
  COMMENT_HANDLER,
  FORUM_POST_HANDLER,
  REGISTRATION_HANDLER,
];

/** Every kind this build serves. */
export const KIND_SPECS: readonly KindSpec[] = [
  ...KIND_HANDLERS.map((handler) => handler.spec),
  IP_SPEC,
];

/** The spec for a kind, or undefined when this build doesn't serve it. */
export function findKindSpec(
  kind: string,
  specs: readonly KindSpec[] = KIND_SPECS,
): KindSpec | undefined {
  return specs.find((spec) => spec.kind === kind);
}

/** Whether an operator has switched a kind off (`SS3_DISABLED_KINDS`). */
export function isKindEnabled(kind: string, disabledKinds: readonly string[]): boolean {
  return !disabledKinds.includes(kind);
}
