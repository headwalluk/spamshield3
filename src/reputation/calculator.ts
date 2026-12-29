/**
 * reputation/calculator.ts — the reputation arithmetic. Pure: `engine.ts` does the queries.
 *
 * ⚠ The order of the steps is part of the result: a trusted address scores 1.0 even inside a bad
 * network. See `docs/parity.md` (*Reputation*).
 */

import { getReputation, ipReputation } from '../scoring/config.js';
import type { IpReputation, ReputationInputs } from './types.js';

/**
 * ss2 rounds the reputation to **2 dp** here, unlike the message score's 3 dp.
 * Kept as its own function so the call site reads as "ss2 rounded here".
 */
export function roundReputation(value: number): number {
  return Math.round(value * 100.0) / 100.0;
}

/**
 * Build the reputation for one address.
 *
 * ⚠ `isVulnProber` falls back to the wrong counter, and a bad network can lose `isHardBlocked`. Both are
 * ss2's and are kept: `docs/parity.md` (*Reputation*).
 */
export function calculateReputation(inputs: ReputationInputs): IpReputation {
  const { ipAddress, counters, isOnAlwaysAllowList, geo, asn, isDataCenter, badNetwork } = inputs;

  const reputation: IpReputation = {
    ipAddress,
    country: geo.country,
    country3: geo.country3,
    countryName: geo.countryName,
    continent: geo.continent,
    continentName: geo.continentName,
    city: geo.city,
    geoSource: geo.source,
    asn: asn.asn,
    asnOrg: asn.asnOrg,
    isDataCenter,
    isAlwaysAllowed: false,
    isSpammer: false,
    isHeavySpammer: false,
    isLoginBruteForcer: false,
    isNetworkAbuser: false,
    isVulnProber: false,
    isHardBlocked: false,
    isBadNetwork: false,
    score: {
      value: ipReputation.baseScore,
      description: '',
      isOk: true,
    },
    isCountryTainted: false,
    latitude: geo.latitude,
    longitude: geo.longitude,
    trustedSource: null,
  };

  // ── 2. Trusted source ─────────────────────────────────────────────────────
  // ⚠ The always-allow list wins over the provider check, and ss2 does not even
  // run the provider lookup when the address is listed.
  reputation.trustedSource = isOnAlwaysAllowList ? 'Always allow list' : inputs.trustedProvider;

  // ── 3. Bad networks ───────────────────────────────────────────────────────
  if (badNetwork) {
    reputation.isBadNetwork = true;
    reputation.isHardBlocked = true;
    reputation.score.value = 0;
    reputation.score.description = 'Bad network';
    // `score.isOk` is cleared at the description step, after a trusted source has had its say.
  }

  // ── 4. Counters ───────────────────────────────────────────────────────────
  if (reputation.trustedSource) {
    // ⚠ A trusted address never has its events counted, however many it has.
    reputation.isAlwaysAllowed = true;
  } else if (counters === null) {
    // No ip_log row — clean.
  } else {
    reputation.isSpammer =
      ipReputation.spammerThreshold > 0
        ? counters.spams >= ipReputation.spammerThreshold
        : counters.spams > 0;

    reputation.isHeavySpammer =
      ipReputation.heavySpammerThreshold > 0 &&
      counters.spams >= ipReputation.heavySpammerThreshold;

    reputation.isLoginBruteForcer =
      ipReputation.badLoginThreshold > 0
        ? counters.failedLogins >= ipReputation.badLoginThreshold
        : counters.failedLogins > 0;

    reputation.isNetworkAbuser =
      ipReputation.networkAbuseThreshold > 0
        ? counters.networkAbuses >= ipReputation.networkAbuseThreshold
        : counters.networkAbuses > 0;

    // ⚠ Reproduced bug: the fallback reads `networkAbuses`, not `vulnProbes`.
    reputation.isVulnProber =
      ipReputation.vulnProbeThreshold > 0
        ? counters.vulnProbes >= ipReputation.vulnProbeThreshold
        : counters.networkAbuses > 0;

    // ⚠ Runs after the bad-network check and overwrites its `isHardBlocked = true`, whenever the address has
    // an `ip_log` row. The score stays 0.
    reputation.isHardBlocked = counters.hardBlocks > 0;

    reputation.score.value -= counters.spams * ipReputation.weights.spam;
    reputation.score.value -= counters.failedLogins * ipReputation.weights.failedLogin;
    reputation.score.value -= counters.networkAbuses * ipReputation.weights.networkAbuse;
    reputation.score.value -= counters.vulnProbes * ipReputation.weights.vulnProbe;
    reputation.score.value -= counters.hardBlocks * ipReputation.weights.hardBlock;
  }

  // ── 5. Clamp, then round ──────────────────────────────────────────────────
  // ⚠ Order matters: clamping an unrounded value and rounding the clamped one
  // is not the same as the reverse for values just outside the range.
  if (reputation.score.value < 0.0) {
    reputation.score.value = 0.0;
  }
  if (reputation.score.value > 1.0) {
    reputation.score.value = 1.0;
  }
  reputation.score.value = roundReputation(reputation.score.value);

  // ── 6. Description ────────────────────────────────────────────────────────
  if (reputation.trustedSource) {
    // ⚠ Beats 'Bad network': a trusted provider inside a bad network scores 1.0.
    reputation.score.value = 1.0;
    reputation.score.description = 'Trusted';
  } else if (reputation.score.description) {
    // Set by the bad-network branch, so never OK.
    reputation.score.isOk = false;
  } else {
    const band = getReputation(reputation.score.value);
    reputation.score.description = band.description ?? '';
    reputation.score.isOk = band.isOk;
  }

  return reputation;
}
