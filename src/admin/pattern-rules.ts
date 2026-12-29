/**
 * admin/pattern-rules.ts — list, add, re-score and switch the registration pattern rules.
 *
 * Writes go straight to `pattern_rules`; each API worker picks them up on its next reload of
 * `pattern-rules` (`RELOAD_MINUTES`). A rule is refused unless its pattern compiles and its
 * own examples behave.
 */

import type { Knex } from 'knex';
import type { PatternPurpose, PatternTarget } from '../scoring/lookups.js';
import { matchingRules } from '../scoring/registration.js';

export const PATTERN_TARGETS: readonly PatternTarget[] = ['email', 'username'];
export const PATTERN_PURPOSES: readonly PatternPurpose[] = ['spam', 'validity'];

/** `pattern_rules.slug` is varchar(64), `pattern` varchar(2048), `description` varchar(255). */
const SLUG_PATTERN = /^[a-z0-9-]{1,64}$/;
const PATTERN_MAX_LENGTH = 2048;
const DESCRIPTION_MAX_LENGTH = 255;

/** A rule's examples: values it must match and values it must not. */
export interface PatternExamples {
  match: string[];
  noMatch: string[];
}

/** One `pattern_rules` row, with its lookups resolved to names. */
export interface PatternRuleRecord {
  id: number;
  slug: string;
  target: PatternTarget;
  purpose: PatternPurpose;
  pattern: string;
  score: number;
  description: string;
  examples: PatternExamples;
  isEnabled: boolean;
}

/** A rule as it is added. */
export type NewPatternRule = Omit<PatternRuleRecord, 'id' | 'isEnabled'>;

/** Every problem with a rule's slug, pattern, description and examples; empty when it may be stored. */
export function patternRuleProblems(rule: NewPatternRule): string[] {
  const problems: string[] = [];
  if (!SLUG_PATTERN.test(rule.slug)) {
    problems.push('slug must be 1-64 lower-case letters, digits and hyphens');
  }
  if (!PATTERN_TARGETS.includes(rule.target)) {
    problems.push(`target must be one of ${PATTERN_TARGETS.join(', ')}`);
  }
  if (!PATTERN_PURPOSES.includes(rule.purpose)) {
    problems.push(`purpose must be one of ${PATTERN_PURPOSES.join(', ')}`);
  }
  if (rule.description.trim() === '' || rule.description.length > DESCRIPTION_MAX_LENGTH) {
    problems.push(`description must be 1-${DESCRIPTION_MAX_LENGTH} characters`);
  }
  if (rule.examples.match.length === 0 || rule.examples.noMatch.length === 0) {
    problems.push('needs at least one match example and one noMatch example');
  }

  let regex: RegExp | null = null;
  if (rule.pattern.length > PATTERN_MAX_LENGTH) {
    problems.push(`pattern is longer than ${PATTERN_MAX_LENGTH} characters`);
  } else {
    try {
      regex = new RegExp(rule.pattern);
    } catch (error) {
      problems.push(`pattern does not compile: ${(error as Error).message}`);
    }
  }

  if (regex !== null) {
    const compiled = [{ ...rule, regex }];
    for (const example of rule.examples.match) {
      if (matchingRules(compiled, example).length === 0) {
        problems.push(`does not match its example "${example}"`);
      }
    }
    for (const example of rule.examples.noMatch) {
      if (matchingRules(compiled, example).length > 0) {
        problems.push(`matches its noMatch example "${example}"`);
      }
    }
  }

  return problems;
}

interface PatternRuleRow {
  id: number;
  slug: string;
  target: string;
  purpose: string;
  pattern: string;
  score: string | number;
  description: string;
  examples: unknown;
  is_enabled: number;
}

/** The examples column: MariaDB returns text, MySQL a parsed value. */
function examplesFrom(stored: unknown): PatternExamples {
  const parsed = (
    typeof stored === 'string' ? JSON.parse(stored) : stored
  ) as Partial<PatternExamples> | null;
  return { match: parsed?.match ?? [], noMatch: parsed?.noMatch ?? [] };
}

/** A row as a record. */
function recordFrom(row: PatternRuleRow): PatternRuleRecord {
  return {
    id: row.id,
    slug: row.slug,
    target: row.target as PatternTarget,
    purpose: row.purpose as PatternPurpose,
    pattern: row.pattern,
    score: Number(row.score),
    description: row.description,
    examples: examplesFrom(row.examples),
    isEnabled: Number(row.is_enabled) > 0,
  };
}

/** Every rule, enabled or not, in id order. */
export async function listPatternRules(db: Knex): Promise<PatternRuleRecord[]> {
  const rows = (await db('pattern_rules')
    .join('pattern_targets', 'pattern_targets.id', 'pattern_rules.target_id')
    .join('pattern_purposes', 'pattern_purposes.id', 'pattern_rules.purpose_id')
    .orderBy('pattern_rules.id')
    .select(
      'pattern_rules.id',
      'pattern_rules.slug',
      { target: 'pattern_targets.name', purpose: 'pattern_purposes.name' },
      'pattern_rules.pattern',
      'pattern_rules.score',
      'pattern_rules.description',
      'pattern_rules.examples',
      'pattern_rules.is_enabled',
    )) as PatternRuleRow[];
  return rows.map(recordFrom);
}

/** One rule by slug, or undefined. */
export async function findPatternRule(
  db: Knex,
  slug: string,
): Promise<PatternRuleRecord | undefined> {
  const rules = await listPatternRules(db);
  return rules.find((rule) => rule.slug === slug);
}

/** A lookup table's id for a name. */
async function lookupId(db: Knex, table: string, name: string): Promise<number> {
  const row = (await db(table).where({ name }).first('id')) as { id: number } | undefined;
  if (row === undefined) {
    throw new Error(`${table} has no row named "${name}"`);
  }
  return row.id;
}

/** Add a rule, refusing one with any problem or a slug already in use. */
export async function addPatternRule(db: Knex, rule: NewPatternRule): Promise<void> {
  const problems = patternRuleProblems(rule);
  if ((await findPatternRule(db, rule.slug)) !== undefined) {
    problems.push(`a rule named "${rule.slug}" already exists`);
  }
  if (problems.length > 0) {
    throw new Error(`Refusing "${rule.slug}":\n  ${problems.join('\n  ')}`);
  }
  await db('pattern_rules').insert({
    slug: rule.slug,
    target_id: await lookupId(db, 'pattern_targets', rule.target),
    purpose_id: await lookupId(db, 'pattern_purposes', rule.purpose),
    pattern: rule.pattern,
    score: rule.score,
    description: rule.description,
    examples: JSON.stringify(rule.examples),
  });
}

/** Change a rule's score, returning the previous one. */
export async function setPatternRuleScore(db: Knex, slug: string, score: number): Promise<number> {
  const rule = await findPatternRule(db, slug);
  if (rule === undefined) {
    throw new Error(`No pattern rule named "${slug}"`);
  }
  await db('pattern_rules').where({ slug }).update({ score });
  return rule.score;
}

/** Switch a rule on or off. */
export async function setPatternRuleEnabled(
  db: Knex,
  slug: string,
  isEnabled: boolean,
): Promise<void> {
  const updated = await db('pattern_rules').where({ slug }).update({ is_enabled: isEnabled });
  if (updated === 0) {
    throw new Error(`No pattern rule named "${slug}"`);
  }
}
