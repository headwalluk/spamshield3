/**
 * scoring/classifiers/url-scanner.ts — scores the links in a message.
 *
 * Any link adds a score. Bad hosts add their own, and unknown hosts that look like URL shorteners add
 * more. The caller's own host and trusted hosts are exempt. ⚠ Reads the raw body.
 */

import { emptyRuleMap } from '../../lookups/store.js';
import { urlScanner as urlScannerConfig } from '../config.js';
import type { BadWebHostsLookup, TrustedWebHostsLookup } from '../lookups.js';
import {
  round2,
  type ClassifierResult,
  type ScoringMessage,
  type SyncClassifier,
} from './types.js';

/**
 * ⚠ `g`-flagged and module-level, so it is shared across every request — but it
 * is only ever used with `String.prototype.match`, which resets `lastIndex`.
 * Do not switch a call site to `.test()` or `.exec()`.
 */
const URL_REGEX =
  /(?:(?:https?|ftp|file):\/\/|www\.|ftp\.)(?:\([-A-Z0-9+&@#/%=~_|$?!:,.]*\)|[-A-Z0-9+&@#/%=~_|$?!:,.])*(?:\([-A-Z0-9+&@#/%=~_|$?!:,.]*\)|[A-Z0-9+&@#/%=~_|$])/gim;

/** Deliberately **not** `g`-flagged, which is what makes `.test()` safe here. */
const URL_START_REGEX = /^((http|https|ftp|file):\/\/)/;

export interface UrlScannerResult extends ClassifierResult {
  /**
   * One entry per host.
   *
   * ⚠ `url` holds the host name, and `score` is the host's total. In the regex tester it is one match's.
   */
  urls: { url: string; count: number; score: number }[];
}

/** What we accumulate per host before folding it into the result. */
interface FoundUrlHost {
  /**
   * The first matched URL for this host. ⚠ Recorded by ss2 and then never
   * read — the output reports the hostname. Kept so the working shape matches.
   */
  url: string;
  score: number;
  count: number;
  /** Sightings that cost `score`: all of them, except body links `allowLinks` waived. */
  chargedCount: number;
}

export const URL_SCANNER_SLUG = 'url-scanner';

export function createUrlScanner(
  badWebHosts: BadWebHostsLookup,
  trustedWebHosts: TrustedWebHostsLookup,
): SyncClassifier<UrlScannerResult> {
  return {
    slug: URL_SCANNER_SLUG,

    scan(message: ScoringMessage, result: UrlScannerResult): void {
      // ⚠ No prototype: `https://__proto__` in a message would otherwise write to `Object.prototype` for every
      // later request. Not a `Map` either: an object lists number-like keys first, and that order is the order
      // of `urls`. See `docs/parity.md` (*Prototype keys*).
      const foundUrlHosts = emptyRuleMap<FoundUrlHost>();
      const foundUnknownShortener: string[] = [];

      // The caller's own hostname is trusted implicitly. The `.` test rejects
      // the empty default and any bare label that could never be a real host.
      const calculatedTrustedUrls: string[] = [];
      if (message.licence.clientHostName && message.licence.clientHostName.includes('.')) {
        calculatedTrustedUrls.push(message.licence.clientHostName);
      }

      result.urls = [];

      // Fields are scanned alongside the body: a link pasted into a "website"
      // field counts exactly as much as one in the message.
      let fieldText = '';

      for (const fieldName of Object.keys(message.fields)) {
        fieldText += ` ${message.fields[fieldName]!.toLowerCase()} `;
      }

      // ⚠ Matched as two strings rather than ss2's one concatenation. The join is a
      // space, which the regex never matches, so the matches and their order are
      // the same; splitting them is what lets `allowLinks` waive body links only.
      const bodyMatches = message.source.raw.toLowerCase().match(URL_REGEX) ?? [];
      const fieldMatches = fieldText.match(URL_REGEX) ?? [];
      const matches = [
        ...bodyMatches.map((text) => ({ text, isInBody: true })),
        ...fieldMatches.map((text) => ({ text, isInBody: false })),
      ];

      for (const { text: match, isInBody } of matches) {
        // `www.example.com` has no scheme, and `new URL` demands one.
        const candidate = URL_START_REGEX.test(match) ? match : `https://${match}`;

        // The regex is looser than the URL parser: a match that won't parse is skipped, unlogged.
        let foundUrlHost = URL.canParse(candidate) ? new URL(candidate).hostname : '';
        if (foundUrlHost.length > 4 && foundUrlHost.slice(0, 4) === 'www.') {
          foundUrlHost = foundUrlHost.slice(4);
        }

        if (!foundUrlHost) {
          continue;
        }

        if (calculatedTrustedUrls.includes(foundUrlHost)) {
          continue;
        }

        if (trustedWebHosts.isTrusted(foundUrlHost)) {
          continue;
        }

        // A host with no rule of its own still costs the flat per-URL score,
        // unless the caller allows links and this one is in the body.
        let urlScore = badWebHosts.getScore(foundUrlHost);
        if (urlScore === 0 && !(isInBody && message.allowLinks === true)) {
          urlScore = urlScannerConfig.urlScore;
        }

        // ⚠ The shortener score is a floor, not an addition: it only applies
        // when it *exceeds* what the host already scores, so a known-bad host
        // is never softened by also looking like a shortener.
        if (
          badWebHosts.looksLikeAnUnknownShortener(foundUrlHost) &&
          urlScannerConfig.unknownUrlShortenerScore > urlScore
        ) {
          urlScore = urlScannerConfig.unknownUrlShortenerScore;

          if (!foundUnknownShortener.includes(foundUrlHost)) {
            message.notes.push(`Looks like a new URL shortener: ${foundUrlHost}`);
            foundUnknownShortener.push(foundUrlHost);
          }
        }

        // ⚠ A host seen twice contributes `score × 2`. Without `allowLinks` every
        // sighting of a host scores the same and none is waived, so this is ss2's
        // fixed-at-first-sighting `count × score`. With it, a waived body link is
        // free while a field link to the same host still costs the flat score.
        if (typeof foundUrlHosts[foundUrlHost] === 'undefined') {
          foundUrlHosts[foundUrlHost] = {
            url: candidate,
            score: urlScore,
            count: 0,
            chargedCount: 0,
          };
        }

        const foundHost = foundUrlHosts[foundUrlHost]!;
        foundHost.score = Math.max(foundHost.score, urlScore);
        foundHost.count += 1;
        if (urlScore !== 0) {
          foundHost.chargedCount += 1;
        }
      }

      let totalUrlCount = 0;
      let uniqueUrlCount = 0;

      for (const foundUrlHost of Object.keys(foundUrlHosts)) {
        const found = foundUrlHosts[foundUrlHost]!;

        totalUrlCount += found.count;
        uniqueUrlCount += 1;

        const urlHostTotalScore = found.chargedCount * found.score;
        result.score += urlHostTotalScore;

        result.urls.push({
          url: foundUrlHost,
          count: found.count,
          score: round2(urlHostTotalScore),
        });
      }

      // ⚠ **Overwrites** the score rather than adding to it. It cannot matter
      // today — nothing above can score when no host was found — but it means a
      // future check added above this line would be silently discarded on
      // link-free messages.
      if (uniqueUrlCount === 0) {
        result.score = urlScannerConfig.cleanScore;
      } else if (uniqueUrlCount === 1) {
        message.notes.push(`Found one URL (total instances=${totalUrlCount})`);
      } else {
        message.notes.push(`Found ${uniqueUrlCount} URLs (total instances=${totalUrlCount})`);
      }
    },
  };
}
