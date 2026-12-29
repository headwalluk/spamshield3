/**
 * imports/checks.ts — the refusal error and size checks shared by the third-party imports.
 */

/** A larger change than this since the last import, either way, is refused unless forced. */
export const MAX_COUNT_CHANGE = 0.2;

const MAX_REPORTED_PROBLEMS = 10;

/** An import that was refused, leaving the stored copy as it was. */
export class ImportRefusedError extends Error {
  constructor(readonly problems: readonly string[]) {
    const shown = problems.slice(0, MAX_REPORTED_PROBLEMS).map((problem) => `  - ${problem}`);
    const hiddenCount = problems.length - shown.length;
    if (hiddenCount > 0) {
      shown.push(`  - and ${hiddenCount} more`);
    }
    super(`Import refused; the stored copy is unchanged:\n${shown.join('\n')}`);
    this.name = 'ImportRefusedError';
  }
}

export interface CountLimits {
  /** Fewer than this is refused as a broken feed. */
  minimumCount: number;
  /** What is being counted, in the plural. */
  noun: string;
}

/** What is wrong with the size of an import, given the last import's count (null if none). */
export function countProblems(
  count: number,
  previousCount: number | null,
  { minimumCount, noun }: CountLimits,
): string[] {
  const problems: string[] = [];
  if (count < minimumCount) {
    problems.push(`only ${count} ${noun}; at least ${minimumCount} are expected (--force skips)`);
  }
  if (
    previousCount !== null &&
    Math.abs(count - previousCount) > previousCount * MAX_COUNT_CHANGE
  ) {
    problems.push(
      `the count moved from ${previousCount} to ${count}, more than ` +
        `${MAX_COUNT_CHANGE * 100}% (--force skips)`,
    );
  }
  return problems;
}
