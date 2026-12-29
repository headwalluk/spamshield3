/**
 * Types for `normalize-strings`, which has none.
 *
 * ⚠ Not the same as `String.prototype.normalize('NFD')`: they differ on letters such as ø and ß, so
 * replacing the package would change scores.
 */
declare module 'normalize-strings' {
  /** Returns `input` with diacritics folded to their base ASCII letters. */
  function normalizeStrings(input: string): string;
  export = normalizeStrings;
}
