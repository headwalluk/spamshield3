/**
 * Checks on the source of the migrations: no `.float()` and no `ENUM`. See `docs/parity.md` (*Schema*).
 */

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, '..', 'src', 'db', 'migrations');

/**
 * Strip comments before matching — the migrations *document* the traps these
 * guards check for, so a naive search hits the explanation rather than real code.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

const migrations = readdirSync(migrationsDir)
  .filter((file) => file.endsWith('.ts'))
  .map((file) => ({
    file,
    source: stripComments(readFileSync(join(migrationsDir, file), 'utf8')),
  }));

describe('migration guards', () => {
  it('finds migrations to check', () => {
    expect(migrations.length).toBeGreaterThan(0);
  });

  it.each(migrations)('$file declares score columns as a bare FLOAT', ({ source }) => {
    // knex's .float() renders as float(8,2) in MySQL: a fixed two-decimal column
    // that silently rounds a third decimal place. ss2 uses a bare FLOAT, and the
    // rule scores are the tuning surface parity depends on, so score columns must
    // be declared with specificType(). See 001_initial_schema.ts.
    expect(source).not.toMatch(/\.float\(/);
  });

  it.each(migrations)('$file does not introduce an ENUM column', ({ source }) => {
    // Project-wide decision: no SQL ENUMs. Use a lookup table keyed by id,
    // or boolean flags. ip_log deliberately keeps ss2's five is_* flags.
    expect(source.toLowerCase()).not.toMatch(/\benum\(/);
  });
});
