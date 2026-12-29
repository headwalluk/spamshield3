/**
 * scoring/classifiers/sender-ip-reputation.ts — turns the sender's reputation into a score.
 *
 * ⚠ The only classifier that waits for the database, so its notes come last. It also fills in
 * `message.sender`, which is returned to the caller.
 */

import ipaddr from 'ipaddr.js';
import type { ReputationEngine } from '../../reputation/engine.js';
import { senderIpReputation as reputationConfig } from '../config.js';
import type { IpReputation } from '../../reputation/types.js';
import type { Classifier, ClassifierResult, ScoringMessage, Sender } from './types.js';

export const SENDER_IP_REPUTATION_SLUG = 'sender-ip-reputation';

/**
 * ⚠ Carries no findings array — ss2 records only the score, and the corpus
 * asserts on that exact shape. The reputation object itself is deliberately not
 * attached (ss2 has the line commented out).
 */
export type SenderIpReputationResult = ClassifierResult;

/**
 * ss2 renders the reputation percentages in its note with `Math.round`, so a
 * score of 0.455 reads as "46%". Kept as its own function because the note text
 * is contract — it is returned to the caller and recorded.
 */
function asPercentage(value: number): number {
  return Math.round(value * 100.0);
}

/** Copy a reputation lookup onto `sender`, as ss2 does before scoring it. Also used by v3 `ip`. */
export function applyReputationToSender(sender: Sender, senderReputation: IpReputation): void {
  // ⚠ Guarded on `country` being truthy: an unlocatable address leaves the
  // sender's country at the pipeline's '??' placeholders rather than null.
  if (senderReputation.country) {
    sender.country = senderReputation.country;
    sender.countryName = senderReputation.countryName ?? '';
    sender.continentName = senderReputation.continentName ?? '';
  }

  sender.isHeavySpammer = senderReputation.isHeavySpammer;
  sender.isSpammer = senderReputation.isSpammer;

  // ── Reported to the caller, not scored ───────────────────────────────
  // ⚠ Set even when GeoIP can't place the address, unlike the country fields above.
  sender.isDataCenter = senderReputation.isDataCenter;
  sender.isAlwaysAllowed = senderReputation.isAlwaysAllowed;
  sender.isHardBlocked = senderReputation.isHardBlocked;
  sender.isBadNetwork = senderReputation.isBadNetwork;
  sender.trustedSource = senderReputation.trustedSource;
  sender.asn = senderReputation.asn;
  sender.asnOrg = senderReputation.asnOrg;

  sender.reputation = {
    value: senderReputation.score.value,
    description: senderReputation.score.description,
    isOk: senderReputation.score.isOk,
  };
}

export function createSenderIpReputation(
  reputation: ReputationEngine,
): Classifier<SenderIpReputationResult> {
  return {
    slug: SENDER_IP_REPUTATION_SLUG,

    async scan(message: ScoringMessage, result: SenderIpReputationResult): Promise<void> {
      const ipAddress = message.sender.ip;

      if (ipAddress === undefined || !ipaddr.isValid(ipAddress)) {
        // ⚠ Scores nothing. An unparseable or absent sender IP means the whole
        // reputation contribution is skipped, so a caller that omits `ip`
        // silently opts out of the heaviest classifier in the system.
        message.notes.push(`Message has no sender IP address`);
        return;
      }

      // A database error fails the request. ss2 left it hanging.
      const senderReputation = await reputation.getIpAddressReputation(
        ipAddress,
        message.licence.id ?? 0,
      );

      applyReputationToSender(message.sender, senderReputation);

      // ⚠ Exclusive: a heavy spammer scores 20 and is *not* also charged the
      // 3.2 for being a spammer, even though both flags are set.
      if (senderReputation.isHeavySpammer) {
        result.score += reputationConfig.heavySpammerScore;
        message.notes.push(`Sender is a known heavy spammer`);
      } else if (senderReputation.isSpammer) {
        result.score += reputationConfig.knownSpammerScore;
        message.notes.push(`Sender is a known spammer`);
      }

      // ── Caller-supplied country restriction ─────────────────────────────
      const restriction = message.countryRestriction;
      if (senderReputation.country && restriction && Array.isArray(restriction.countryCodes)) {
        if (restriction.mode === 'block-list') {
          if (restriction.countryCodes.includes(senderReputation.country)) {
            message.notes.push(`Sender IP country (${senderReputation.country}) is blocked`);
            result.score += reputationConfig.ipIsInCountryBlockList;
          }
        } else if (restriction.mode === 'allow-list') {
          if (!restriction.countryCodes.includes(senderReputation.country)) {
            message.notes.push(`Sender IP country (${senderReputation.country}) is not allowed`);
            result.score += reputationConfig.ipIsInNotInCountryAllowList;
          }
        }
        // ⚠ Any other `mode` — including a missing one — is ignored entirely.
      }

      // ── Low-reputation cutoff ───────────────────────────────────────────
      // ⚠ Applied *in addition* to the spammer scores above, so a heavy spammer
      // below the cutoff is charged 20 + 50.
      if (
        reputationConfig.lowReputationCutoff.threshold > 0.0 &&
        senderReputation.score.value <= reputationConfig.lowReputationCutoff.threshold
      ) {
        message.notes.push(
          `Sender reputation ${asPercentage(senderReputation.score.value)}% is less than ` +
            `cut-off threshold of ${asPercentage(reputationConfig.lowReputationCutoff.threshold)}%`,
        );
        result.score += reputationConfig.lowReputationCutoff.score;
      }
    },
  };
}
