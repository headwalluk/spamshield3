/**
 * scoring/classifiers/suspicious-email-address-scanner.ts — scores email addresses in the fields.
 *
 * Three signals add up: several dots before the `@`, a `%` or `&` there, and a domain that is on the
 * bad-web-hosts list or in a country the caller blocks.
 */

import { emptyRuleMap } from '../../lookups/store.js';
import { suspiciousEmails } from '../config.js';
import type { BadWebHostsLookup } from '../lookups.js';
import type { ClassifierResult, ScoringMessage, SyncClassifier } from './types.js';

/**
 * Whether text looks like an email address. Loose on purpose.
 *
 * ⚠ No `g` flag: it is shared, and `.test()` would carry `lastIndex` from one field to the next.
 */
const EMAIL_REGEX = /\S+@\S+\.\S+/;

export interface SuspiciousEmailAddressResult extends ClassifierResult {
  addresses: { address: string; score: number; count: number }[];
}

export const SUSPICIOUS_EMAIL_ADDRESS_SCANNER_SLUG = 'suspicious-email-address-scanner';

/** The note for a listed domain. ⚠ The v3 scrub recognises this wording: `src/v3/retention.ts`. */
export function taintedDomainNote(domain: string): string {
  return `Sender domain "${domain}" is tainted`;
}

export function createSuspiciousEmailAddressScanner(
  badWebHosts: BadWebHostsLookup,
): SyncClassifier<SuspiciousEmailAddressResult> {
  return {
    slug: SUSPICIOUS_EMAIL_ADDRESS_SCANNER_SLUG,

    scan(message: ScoringMessage, result: SuspiciousEmailAddressResult): void {
      // ⚠ Keyed by the raw field value. A prototype key cannot reach this map —
      // every key has to clear `EMAIL_REGEX` first, and no `Object.prototype`
      // member contains an `@` — but it is built null-prototype anyway so the
      // guarantee does not rest on a regex someone may later loosen.
      const foundAddresses = emptyRuleMap<{ address: string; score: number; count: number }>();

      // Turn the caller's blocked countries into email suffixes: block `RU` and
      // a `.ru` address is suspicious regardless of where the sender connected
      // from. ⚠ Only `block-list` mode contributes; under `allow-list` the
      // country logic belongs to the reputation classifier, so this stays empty.
      const blockedEmailSuffixes: string[] = [];
      const { countryRestriction } = message;

      if (
        countryRestriction &&
        Array.isArray(countryRestriction.countryCodes) &&
        countryRestriction.mode === 'block-list'
      ) {
        for (const countryCode of countryRestriction.countryCodes) {
          const suffix = `.${countryCode.toLowerCase()}`;
          if (!blockedEmailSuffixes.includes(suffix)) {
            blockedEmailSuffixes.push(suffix);
          }
        }
      }

      for (const fieldName of Object.keys(message.fields)) {
        const testValue = message.fields[fieldName]!;

        if (!EMAIL_REGEX.test(testValue)) {
          continue;
        }

        // Everything before the first `@`. ss2 wrote this as
        // `new String(testValue.split('@', 1))` — an array-to-string coercion
        // that yields the first element, and a `String` object rather than a
        // primitive. Same result, without the wrapper.
        const prefix = testValue.split('@', 1)[0]!;

        let thisScore = 0;

        // ⚠ Tiers are checked harshest-first and only one fires per signal.
        const dotCount = (prefix.match(/\./g) ?? []).length;

        if (dotCount >= suspiciousEmails.dotsInPrefix.threshold2) {
          message.notes.push(
            `Found an email address with ${dotCount} dots in the prefix (extreme)`,
          );
          thisScore += suspiciousEmails.dotsInPrefix.score2;
        } else if (dotCount >= suspiciousEmails.dotsInPrefix.threshold) {
          message.notes.push(`Found an email address with ${dotCount} dots in the prefix`);
          thisScore += suspiciousEmails.dotsInPrefix.score;
        }

        const unusualCharacterCount = (prefix.match(/[%&]/g) ?? []).length;

        if (unusualCharacterCount >= suspiciousEmails.unusualCharactersInPrefix.threshold2) {
          message.notes.push(
            `Found an email address with ${unusualCharacterCount} unusual characters in the prefix (extreme)`,
          );
          thisScore += suspiciousEmails.unusualCharactersInPrefix.score2;
        } else if (unusualCharacterCount >= suspiciousEmails.unusualCharactersInPrefix.threshold) {
          message.notes.push(
            `Found an email address with ${unusualCharacterCount} unusual characters in the prefix`,
          );
          thisScore += suspiciousEmails.unusualCharactersInPrefix.score;
        }

        // ⚠ The suffix is taken from the **whole value**, not the domain, so a
        // local part containing a later dot than the domain does cannot occur —
        // but a value like `a@b.co.uk` yields `.uk`, the effective TLD.
        const testSuffix = testValue.slice(testValue.lastIndexOf('.'));

        // ⚠ Everything after the *first* `@`. An address with two `@`s keeps
        // the second one in the "domain", which then matches nothing.
        const emailDomain = testValue.slice(testValue.indexOf('@') + 1);
        const domainScore = badWebHosts.getScore(emailDomain);

        if (testSuffix && blockedEmailSuffixes.includes(testSuffix)) {
          message.notes.push(`Sender country for "${testSuffix}" email addresses is blocked`);
          thisScore += suspiciousEmails.blockedSendingCountryDomain.score;
        }

        if (domainScore !== 0) {
          message.notes.push(taintedDomainNote(emailDomain));
          thisScore += domainScore;
        }

        // ⚠ An address in two fields is scored twice, so its `score` is already the sum. `count` says how often
        // it appeared.
        const existing = foundAddresses[testValue];

        if (typeof existing === 'undefined') {
          foundAddresses[testValue] = { address: testValue, score: thisScore, count: 1 };
        } else {
          existing.score += thisScore;
          existing.count += 1;
        }

        result.score += thisScore;
      }

      // ⚠ Every address that parsed is listed, including the ones that scored
      // nothing — the field is a record of what was seen, not of what was
      // penalised. ss2 also counted the scoring ones into a `matchCount` it
      // never read; there is no note for this classifier.
      result.addresses = Object.values(foundAddresses);
    },
  };
}
