/**
 * v3/classifications.ts — writes the `classifications` record of each v3 verdict.
 *
 * See `docs/privacy.md`. Table: migration `005`.
 */

import type { Knex } from 'knex';
import { parseAddress } from '../auth/networks.js';
import { networkBytes, SCRUB_VERSION, scrubDetail, scrubInput } from './retention.js';

/** The verdicts, as `verdicts` seeds them. */
export type Verdict = 'ham' | 'neutral' | 'spam';

/** `verdicts.id` by name, as migration `005` seeds them. */
const VERDICT_IDS: Readonly<Record<Verdict, number>> = { ham: 1, neutral: 2, spam: 3 };

/** `object_kinds.id` by name, for the kinds this build stores (migration `005`). */
const KIND_IDS: Readonly<Record<string, number>> = {
  'contact-message': 1,
  comment: 2,
  'forum-post': 3,
  registration: 4,
};

/** One classification, as the route hands it over. */
export interface ClassificationRecord {
  id: Buffer;
  kind: string;
  licenceId: number;
  apiKeyId: number;
  siteId: number | null;
  createdAt: Date;
  verdict: Verdict;
  score: number;
  profile: string;
  clientIp: string | null;
  reference: string | null;
  /** The request as sent. Holds personal data. */
  input: unknown;
  /** The rule-level detail no caller sees. */
  detail: unknown;
  /** False to store the request already scrubbed, for an account that opted out. */
  storeInputs: boolean;
}

/** Where classifications are recorded. */
export interface ClassificationStore {
  save(record: ClassificationRecord): Promise<void>;
}

/** The 4- or 16-byte form of an address, or null when there is none. */
export function addressBytes(address: string | null): Buffer | null {
  const parsed = address === null ? null : parseAddress(address);
  return parsed ? Buffer.from(parsed.toByteArray()) : null;
}

/** The production `ClassificationStore`, on knex; `hashSalt` scrubs opted-out accounts' rows. */
export function createClassificationStore(db: Knex, hashSalt: string): ClassificationStore {
  return {
    save: async (record) => {
      const isScrubbed = !record.storeInputs;
      const clientIpBin = addressBytes(record.clientIp);
      const kindId = Object.hasOwn(KIND_IDS, record.kind) ? KIND_IDS[record.kind] : undefined;
      if (kindId === undefined) {
        throw new Error(`No object_kinds id for kind "${record.kind}"`);
      }

      await db('classifications').insert({
        id: record.id,
        kind_id: kindId,
        licence_id: record.licenceId,
        api_key_id: record.apiKeyId,
        site_id: record.siteId,
        created_at: record.createdAt,
        verdict_id: VERDICT_IDS[record.verdict],
        score: record.score,
        profile: record.profile,
        client_ip_bin: isScrubbed ? networkBytes(clientIpBin) : clientIpBin,
        reference: record.reference,
        input: JSON.stringify(isScrubbed ? scrubInput(record.input, hashSalt) : record.input),
        detail: JSON.stringify(isScrubbed ? scrubDetail(record.detail, hashSalt) : record.detail),
        scrubbed_at: isScrubbed ? record.createdAt : null,
        scrub_version: isScrubbed ? SCRUB_VERSION : null,
      });
    },
  };
}
