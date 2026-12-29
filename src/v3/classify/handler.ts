/**
 * v3/classify/handler.ts — what a classify kind provides to the shared route.
 *
 * See `docs/api-v3.md` (*Routes*). The route does auth, metering, the spam event, storage and the
 * envelope; a kind only turns a validated request into a `KindResult`.
 */

import type { CallTypeName } from '../../http/metering.js';
import type { Licence } from '../../http/licence.js';
import type { ReputationEngine } from '../../reputation/engine.js';
import type { Lookups } from '../../scoring/lookups.js';
import type { ClassifierRegistry } from '../../scoring/message-checker.js';
import type { Verdict } from '../classifications.js';
import type { IpProfile } from '../ip-profile.js';
import type { KindSpec } from '../kinds.js';
import type { Reason } from './reasons.js';

/** What a kind may use while classifying. */
export interface ClassifyContext {
  licence: Licence;
  classifiers: ClassifierRegistry;
  lookups: Lookups;
  /** For kinds that look the client up directly; null in a build without it. */
  reputation: ReputationEngine | null;
}

/** One classification, before the route wraps it in the envelope. */
export interface KindResult {
  score: number;
  verdict: Verdict;
  thresholds: { ham: number; spam: number };
  reasons: Reason[];
  /** The `client` block. */
  client: IpProfile | null;
  /** The address a spam event is written against. */
  clientIp: string | null;
  /** True for an address a trusted provider covers, which never gets a spam event. */
  isTrustedClient: boolean;
  /** Rule-level detail: stored, never returned. */
  detail: unknown;
  notes: string[];
  /** Non-finite scores the pipeline replaced; logged as defects, never returned. */
  scoringDefects: string[];
  /** Kind-specific response blocks, placed after `client`. */
  blocks?: Record<string, unknown>;
}

/** A classify kind served at `POST /v3/classify/{spec.kind}`. */
export interface KindHandler {
  spec: KindSpec;
  /** Reported as `engine.profile` and stored with each classification. */
  profile: string;
  callType: CallTypeName;
  /** `body` has passed `spec.requestSchema`. */
  classify(body: unknown, context: ClassifyContext): Promise<KindResult>;
}
