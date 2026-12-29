/**
 * v3/classify/ip.ts — the `ip` kind: an address's reputation as a verdict.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/ip`). A lookup, not a scored object: no score, no
 * thresholds, nothing stored and no reputation written.
 */

import type { IpReputation } from '../../reputation/types.js';
import { applyReputationToSender } from '../../scoring/classifiers/sender-ip-reputation.js';
import { createUnenrichedSender } from '../../scoring/message-checker.js';
import type { Verdict } from '../classifications.js';
import { ipProfileFrom, type IpProfile } from '../ip-profile.js';
import type { KindSpec } from '../kinds.js';
import { REFERENCE_SCHEMA } from '../schema-parts.js';
import { IP_ADDRESS_FORMAT } from '../validation.js';
import type { Reason } from './reasons.js';

export const IP_KIND = 'ip';
export const IP_PROFILE = 'ip@1';

/** The most addresses one request may look up. */
export const IP_BATCH_LIMIT = 100;

/** Room for a full batch of IPv6 addresses. */
const BODY_LIMIT_BYTES = 16 * 1024;

const ADDRESS_SCHEMA = { type: 'string', format: IP_ADDRESS_FORMAT } as const;

/** The request schema. Exactly one of `ip` and `ips` is checked by the route. */
export const IP_SCHEMA = {
  type: 'object',
  properties: {
    reference: REFERENCE_SCHEMA,
    ip: ADDRESS_SCHEMA,
    ips: { type: 'array', minItems: 1, maxItems: IP_BATCH_LIMIT, items: ADDRESS_SCHEMA },
  },
} as const;

/** A request that has passed `IP_SCHEMA`. */
export interface IpRequest {
  reference?: string;
  ip?: string;
  ips?: string[];
}

/** The spec served at `GET /v3/kinds/ip`. */
export const IP_SPEC: KindSpec = {
  kind: IP_KIND,
  specVersion: 1,
  title: 'IP address',
  description: `The reputation of one address, or up to ${IP_BATCH_LIMIT} in a batch. Each address is metered.`,
  requestSchema: IP_SCHEMA,
  signals: [],
  policy: [],
  thresholds: null,
  bodyLimitBytes: BODY_LIMIT_BYTES,
  spamEvent: null,
  guidance: {
    ham: 'Allow.',
    neutral: 'Allow, and watch.',
    spam: 'Refuse, or challenge.',
  },
};

const REASON_MESSAGES = {
  'client.hard-blocked': "The address is blocked by this server's operator",
  'client.trusted': 'The address belongs to a trusted network provider',
  'client.allow-listed': 'The address is on an allow list',
  'client.heavy-spammer': 'The address has sent a lot of spam recently',
  'client.bad-network': 'The address is in a network known for abuse',
  'client.spammer': 'The address has sent spam recently',
  'client.reputation': 'The address has a poor reputation',
} as const;

type IpReasonCode = keyof typeof REASON_MESSAGES;

/** The verdict and its reasons for one lookup. Hard-blocked beats every allow. */
export function ipVerdictFor(reputation: IpReputation): { verdict: Verdict; reasons: Reason[] } {
  const codes: IpReasonCode[] = [];
  let verdict: Verdict = 'ham';

  if (reputation.isHardBlocked) {
    verdict = 'spam';
    codes.push('client.hard-blocked');
  } else if (reputation.trustedSource !== null) {
    codes.push('client.trusted');
  } else if (reputation.isAlwaysAllowed) {
    codes.push('client.allow-listed');
  } else {
    if (reputation.isHeavySpammer) {
      codes.push('client.heavy-spammer');
    }
    if (reputation.isBadNetwork) {
      codes.push('client.bad-network');
    }
    if (!reputation.isHeavySpammer && reputation.isSpammer) {
      codes.push('client.spammer');
    }
    if (!reputation.isBadNetwork && !reputation.score.isOk) {
      codes.push('client.reputation');
    }

    if (reputation.isHeavySpammer || reputation.isBadNetwork) {
      verdict = 'spam';
    } else if (codes.length > 0) {
      verdict = 'neutral';
    }
  }

  return {
    verdict,
    reasons: codes.map((code) => ({ code, score: null, message: REASON_MESSAGES[code] })),
  };
}

/** The IP profile for a lookup: the same shape and mapping as every content kind's `client`. */
export function ipProfileFromReputation(address: string, reputation: IpReputation): IpProfile {
  const sender = createUnenrichedSender(address);
  applyReputationToSender(sender, reputation);
  // Never null: the sender was built with an address.
  return ipProfileFrom(sender) as IpProfile;
}
