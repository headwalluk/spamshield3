/**
 * v3/ip-profile.ts — the v3 IP profile, built from legacy's `sender`.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/ip`).
 */

import type { Sender } from '../scoring/classifiers/types.js';

/** The IP profile every content kind returns as `client`. */
export interface IpProfile {
  ip: string;
  country: string;
  countryName: string;
  continentName: string;
  isHeavySpammer: boolean;
  isSpammer: boolean;
  isDataCenter: boolean;
  isAlwaysAllowed: boolean;
  isHardBlocked: boolean;
  isBadNetwork: boolean;
  trustedSource: string | null;
  asn: number | null;
  asnOrg: string | null;
  reputation: { value: number | null; description: string | null; isOk: boolean | null };
}

/** The profile for a scored sender, or null when no IP was sent. */
export function ipProfileFrom(sender: Sender): IpProfile | null {
  let profile: IpProfile | null = null;

  if (sender.ip !== undefined) {
    const reputation = sender.reputation;
    profile = {
      ip: sender.ip,
      country: sender.country,
      countryName: sender.countryName,
      continentName: sender.continentName,
      isHeavySpammer: sender.isHeavySpammer,
      isSpammer: sender.isSpammer,
      isDataCenter: sender.isDataCenter,
      isAlwaysAllowed: sender.isAlwaysAllowed,
      isHardBlocked: sender.isHardBlocked,
      isBadNetwork: sender.isBadNetwork,
      trustedSource: sender.trustedSource,
      asn: sender.asn,
      asnOrg: sender.asnOrg,
      reputation: {
        value: reputation.value,
        description: reputation.description,
        isOk: reputation.isOk,
      },
    };
  }

  return profile;
}
