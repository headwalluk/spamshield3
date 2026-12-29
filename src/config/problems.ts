/**
 * config/problems.ts — reporting configuration and start-up problems an operator must fix.
 *
 * These are not bugs, so they are printed as a plain list without a stack trace.
 */

/** The exit code for a configuration error (sysexits.h `EX_CONFIG`). */
export const EXIT_CONFIG = 78;

/** A problem the operator fixes by changing settings or running a command; carries every problem found. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(heading: string, problems: readonly string[], footer: string) {
    super(formatProblems(heading, problems, footer));
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** Lay out a heading, one bullet per problem, and a closing line. */
export function formatProblems(
  heading: string,
  problems: readonly string[],
  footer: string,
): string {
  const bullets = problems.map((problem) => `  - ${problem}`).join('\n');
  return `${heading}\n\n${bullets}\n\n${footer}`;
}

/** The error for problems found while reading the settings in `source`. */
export function settingsError(source: string, problems: readonly string[]): ConfigError {
  return new ConfigError(
    `Spam Shield 3 can't start. These settings in ${source} need fixing:`,
    problems,
    '.env.sample describes every setting. Nothing was started or changed.',
  );
}

/** The error for a database that is behind this build's migrations. */
export function migrationError(problems: readonly string[]): ConfigError {
  return new ConfigError(
    "Spam Shield 3 can't start. The database is behind this version:",
    problems,
    'Run `ss3 db migrate`, then start it again. Nothing was started.',
  );
}

/** The error for a database that can't be reached or logged in to. */
export function connectionError(problems: readonly string[]): ConfigError {
  return new ConfigError(
    "Spam Shield 3 can't start. It couldn't use the database:",
    problems,
    'Check SS3_DB_HOST, SS3_DB_PORT, SS3_DB_NAME, SS3_DB_USER and SS3_DB_PASSWORD in .env. Nothing was started.',
  );
}

/** Driver codes for a table or column this build expects but the database lacks. */
const MIGRATION_CODES = new Set(['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']);

/** Driver and socket codes for a database that can't be reached or logged in to. */
const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
]);

/** An error's driver fields: `code`, and mysql2's `sqlMessage`, which omits the SQL text. */
type CodedError = Error & { code?: unknown; sqlMessage?: unknown; lookup?: unknown };

/** The deepest `code` on an error or its `cause` chain, with its message, if any. */
function codeOf(error: unknown): { code: string; message: string } | null {
  let found: { code: string; message: string } | null = null;
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const coded = current as CodedError;
    if (typeof coded.code === 'string') {
      const message = typeof coded.sqlMessage === 'string' ? coded.sqlMessage : coded.message;
      found = { code: coded.code, message };
    }
    current = current.cause;
  }
  return found;
}

/** The operator-facing error for a start-up failure they can fix, or null for anything else. */
export function operatorError(error: unknown): ConfigError | null {
  if (error instanceof ConfigError) {
    return error;
  }
  const coded = codeOf(error);
  if (coded === null) {
    return null;
  }
  // A LookupLoadError names the lookup; duck-typed so this module imports nothing from lookups/.
  const lookup = (error as CodedError).lookup;
  const problem =
    typeof lookup === 'string' ? `Loading the ${lookup} lookup: ${coded.message}` : coded.message;
  let result: ConfigError | null = null;
  if (MIGRATION_CODES.has(coded.code)) {
    result = migrationError([problem]);
  } else if (CONNECTION_CODES.has(coded.code)) {
    result = connectionError([problem]);
  }
  return result;
}
