/**
 * scoring/blocked-emails.ts — scores the operator-blocked addresses found in a request's text.
 *
 * See `docs/rules.md` (*Blocked email addresses*). Each distinct blocked address adds its own
 * score once, however often it appears. Used by every v3 kind that carries text; legacy never.
 */

import { extractEmailAddresses } from '../email/addresses.js';
import type { BlockedEmailsLookup } from './lookups.js';

/** What the scan found: the total and each blocked address with its score. */
export interface BlockedEmailsResult {
  score: number;
  addresses: Array<{ address: string; score: number }>;
}

/** The blocked addresses in `texts` and the sum of their scores. */
export function scanBlockedEmails(
  texts: ReadonlyArray<string>,
  blockedEmails: BlockedEmailsLookup,
): BlockedEmailsResult {
  const seen = new Set<string>();
  const result: BlockedEmailsResult = { score: 0, addresses: [] };

  for (const text of texts) {
    for (const address of extractEmailAddresses(text)) {
      if (seen.has(address)) {
        continue;
      }
      seen.add(address);
      const score = blockedEmails.getScore(address);
      if (typeof score === 'number' && Number.isFinite(score)) {
        result.score += score;
        result.addresses.push({ address, score });
      }
    }
  }

  return result;
}
