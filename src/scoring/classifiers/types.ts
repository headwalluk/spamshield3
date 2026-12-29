/**
 * scoring/classifiers/types.ts — what every classifier is given and returns.
 *
 * ⚠ Results are returned to callers and stored, so their field names and the order classifiers are
 * registered in are part of the contract. See `docs/parity.md` (*Scoring traps*).
 */

import type { TokenisedMessage } from '../tokeniser.js';

/**
 * A caller-supplied restriction on the sender's country.
 *
 * ⚠ Taken straight off the request body in ss2 (`req.body.countryRestriction`),
 * so every field is untrusted and may be absent or the wrong type. The
 * classifiers guard accordingly rather than assuming the shape.
 */
export interface CountryRestriction {
  /** Only `'block-list'` is meaningful to the email scanner; `'allow-list'`
   *  is handled by the reputation classifier instead. */
  mode?: string;
  countryCodes?: string[];
}

/**
 * Caller-supplied per-script thresholds, keyed by the tokeniser's language
 * slugs (`latin`, `cyrillic`, `bengali`, `nonLatin`) and valued 0–1.
 *
 * In practice callers only ever set `nonLatin`. Also untrusted request input.
 */
export type ScriptRestriction = Record<string, number>;

/**
 * The sender. Only `ip` comes from the caller; the rest is looked up.
 *
 * ⚠ The key order is part of the `POST /message` response.
 */
export interface Sender {
  /** Always present as a key, as in ss2, even when the caller sent no IP. */
  ip: string | undefined;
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
  /**
   * ⚠ `null` means **not assessed** — no sender IP, or an unparseable one — and
   * is deliberately distinct from a clean `1.0`. A real lookup always yields a
   * value, so a null here says the heaviest classifier in the system never ran.
   */
  reputation: {
    value: number | null;
    description: string | null;
    isOk: boolean | null;
  };
}

/** What the classifiers read. */
export interface ScoringMessage {
  /** The tokeniser's output for this submission. */
  source: TokenisedMessage;
  licence: {
    /**
     * The authenticated licence's id. Read by `sender-ip-reputation`, which
     * scopes the always-allow lookup to it.
     */
    id?: number;
    /**
     * ⚠ Passed to the lookups but never honoured — see `BadWordsLookup`. Kept
     * because it is part of ss2's call shape, not because it selects anything.
     */
    language: string;
    /**
     * The caller's own hostname, resolved from the licence. URLs pointing at it
     * are trusted implicitly — a contact form quoting its own site is not spam.
     * ss2 defaults it to `''`, so treat empty as "no implicit trust".
     */
    clientHostName?: string;
  };
  /** Submitted form fields, name → value. Always an object; may be empty. */
  fields: Record<string, string>;
  /**
   * The sender.
   *
   * ⚠ `sender-ip-reputation` writes to this, and it is returned to the caller.
   */
  sender: Sender;
  /** Human-readable findings, appended to by any classifier. Order matters. */
  notes: string[];
  /**
   * Untrusted request input; absent on most submissions.
   *
   * Explicitly `| undefined` because the pipeline assigns the key unconditionally
   * from the request body, exactly as ss2 does, so under
   * `exactOptionalPropertyTypes` the key may be present *and* undefined.
   */
  countryRestriction?: CountryRestriction | undefined;
  /** Untrusted request input; absent on most submissions. See above. */
  scriptRestriction?: ScriptRestriction | undefined;
  /**
   * v3 only (`policy.allowLinks`): an unlisted host in the body costs nothing. Listed hosts,
   * shorteners and links in the fields still score. Absent on every legacy request.
   */
  allowLinks?: boolean | undefined;
}

/** Every classifier result carries a score; the rest of the shape varies. */
export interface ClassifierResult {
  score: number;
}

/**
 * `scan` may return a promise — `sender-ip-reputation` will, since it queries
 * the reputation store. The classifiers in this milestone are all synchronous,
 * and say so by returning `void`.
 */
export interface Classifier<Result extends ClassifierResult = ClassifierResult> {
  /**
   * The stable identifier used as the key in `message.classifiers` and in the
   * corpus oracle. ⚠ These are ss2's slugs and are not always the module name —
   * `bad-field-checker.js` registers as `bad-fields`.
   */
  readonly slug: string;
  scan(message: ScoringMessage, result: Result): void | Promise<void>;
}

/** A classifier that needs only memory, so there is nothing to await. */
export interface SyncClassifier<
  Result extends ClassifierResult = ClassifierResult,
> extends Classifier<Result> {
  scan(message: ScoringMessage, result: Result): void;
}

/**
 * Round to 2 decimal places, with halves going up.
 *
 * ⚠ Where this is called is part of the score: rounding earlier or later gives a different total.
 */
export function round2(value: number): number {
  return Math.round(value * 100.0) / 100.0;
}
