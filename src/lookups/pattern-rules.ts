/**
 * lookups/pattern-rules.ts — the registration pattern rules (`pattern_rules`).
 *
 * See `docs/rules.md` (*Registration rules*). Enabled rows only, compiled without flags and
 * grouped by target. A pattern that won't compile is skipped and logged, as `regex-tests` does.
 */

import type { Knex } from 'knex';
import type {
  PatternPurpose,
  PatternRule,
  PatternRulesLookup,
  PatternTarget,
} from '../scoring/lookups.js';
import {
  createLookupStore,
  toScore,
  SILENT_LOGGER,
  type BuiltStore,
  type LookupLogger,
  type LookupStore,
} from './store.js';

export interface PatternRuleRow {
  slug: string;
  target: string;
  purpose: string;
  pattern: string;
  score: unknown;
}

export type PatternRulesStore = Readonly<Record<PatternTarget, readonly PatternRule[]>>;

const EMPTY: PatternRulesStore = { email: [], username: [] };

/** Whether a lookup name is a target this build scores. */
function isTarget(name: string): name is PatternTarget {
  return name === 'email' || name === 'username';
}

/** Whether a lookup name is a purpose this build knows. */
function isPurpose(name: string): name is PatternPurpose {
  return name === 'spam' || name === 'validity';
}

/** Compile and group the rows; a bad pattern or an unknown target or purpose drops that row. */
export function buildPatternRules(
  rows: readonly PatternRuleRow[],
  logger: LookupLogger = SILENT_LOGGER,
): BuiltStore<PatternRulesStore> {
  const byTarget: Record<PatternTarget, PatternRule[]> = { email: [], username: [] };
  let count = 0;

  for (const row of rows) {
    if (!isTarget(row.target) || !isPurpose(row.purpose)) {
      logger.error(
        `Pattern rule "${row.slug}" has an unknown target "${row.target}" or purpose "${row.purpose}"`,
      );
      continue;
    }

    let regex: RegExp;
    try {
      regex = new RegExp(row.pattern);
    } catch (error) {
      logger.error(`Invalid pattern rule "${row.slug}": ${(error as Error).message}`);
      continue;
    }

    byTarget[row.target].push({
      slug: row.slug,
      target: row.target,
      purpose: row.purpose,
      regex,
      score: toScore(row.score),
    });
    count += 1;
  }

  return { store: byTarget, count };
}

export function createPatternRulesLookup(
  db: Knex,
  logger: LookupLogger = SILENT_LOGGER,
): PatternRulesLookup & LookupStore<PatternRulesStore> {
  const store = createLookupStore<PatternRuleRow, PatternRulesStore>(
    'pattern-rules',
    () =>
      db('pattern_rules')
        .join('pattern_targets', 'pattern_targets.id', 'pattern_rules.target_id')
        .join('pattern_purposes', 'pattern_purposes.id', 'pattern_rules.purpose_id')
        .where('pattern_rules.is_enabled', 1)
        .orderBy('pattern_rules.id')
        .select({
          slug: 'pattern_rules.slug',
          target: 'pattern_targets.name',
          purpose: 'pattern_purposes.name',
          pattern: 'pattern_rules.pattern',
          score: 'pattern_rules.score',
        }) as Promise<PatternRuleRow[]>,
    (rows) => buildPatternRules(rows, logger),
    EMPTY,
  );

  return { ...store, getRules: (target) => store.get()[target] };
}
