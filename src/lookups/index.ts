/**
 * lookups/index.ts — builds the fourteen rule lists and reloads them.
 *
 * `loadAll()` fills every list before the server opens its port; `start()` then sets the timers. See
 * `docs/rule-lookups.md`.
 */

import type { Knex } from 'knex';
import { schedule, type ScheduledTask } from 'node-cron';
import type { Lookups } from '../scoring/lookups.js';
import { createBadFieldsLookup } from './bad-fields.js';
import { createBadNetworksLookup } from './bad-networks.js';
import { createBadOpeningPhrasesLookup } from './bad-opening-phrases.js';
import { createBadPhrasesLookup } from './bad-phrases.js';
import { createBadWebHostsLookup } from './bad-web-hosts.js';
import { createBadWholeMessagesLookup } from './bad-whole-messages.js';
import { createBadWordsLookup } from './bad-words.js';
import { createBlockedEmailsLookup } from './blocked-emails.js';
import { createCountriesLookup } from './countries.js';
import { createDatacenterAsnsLookup } from './datacenter-asns.js';
import { createPatternRulesLookup } from './pattern-rules.js';
import { createRegexTestsLookup } from './regex-tests.js';
import { createSalutationsLookup } from './salutations.js';
import { createTrustedWebHostsLookup } from './trusted-web-hosts.js';
import { SILENT_LOGGER, type LookupLogger, type ReloadableLookup } from './store.js';

/**
 * Minutes between reloads. Each list has its own, so they don't all reload together.
 *
 * ⚠ These become cron steps, which restart each hour: 11 fires at :55 and again at :00.
 */
export const RELOAD_MINUTES: Readonly<Record<string, number>> = {
  'bad-web-hosts': 11,
  'bad-words': 12,
  'trusted-web-hosts': 13,
  'bad-whole-messages': 14,
  'regex-tests': 15,
  countries: 16,
  'bad-fields': 17,
  salutations: 18,
  'bad-phrases': 19,
  'bad-opening-phrases': 20,
  'bad-networks': 22,
  'pattern-rules': 23,
  'blocked-emails': 24,
  'datacenter-asns': 25,
};

/**
 * Seconds of delay per PM2 worker, so the workers don't all reload a list at the same moment.
 * Re-tokenising the rules blocks the event loop for a few milliseconds. See `docs/rule-lookups.md`.
 */
export const WORKER_OFFSET_SECONDS = 10;

/**
 * The cron expression for one list on one worker. The first of its six fields is seconds, and holds the
 * worker's offset, which wraps at 60.
 */
export function reloadSchedule(minutes: number, workerIndex: number): string {
  const offsetSeconds = (workerIndex * WORKER_OFFSET_SECONDS) % 60;
  return `${offsetSeconds} */${minutes} * * * *`;
}

export interface LookupLoadResult {
  name: string;
  count: number;
}

export interface LookupRegistry {
  /** The lookups themselves, as the scoring pipeline consumes them. */
  readonly lookups: Lookups;
  /** Everything refreshable. */
  readonly reloadables: readonly ReloadableLookup[];
  /** Populate every lookup. Rejects if any fails — see `start()`. */
  loadAll(): Promise<LookupLoadResult[]>;
  /** Register the staggered reload timers. Call *after* `loadAll()` resolves. */
  start(): void;
  /** Stop every timer. Idempotent. */
  stop(): void;
}

/** Thrown by `loadAll()` so the caller knows which lookup failed, not just that one did. */
export class LookupLoadError extends Error {
  constructor(
    readonly lookup: string,
    override readonly cause: unknown,
  ) {
    super(`Failed to load lookup "${lookup}": ${(cause as Error)?.message ?? String(cause)}`);
    this.name = 'LookupLoadError';
  }
}

export interface LookupRegistryOptions {
  logger?: LookupLogger;
  /** This process's index in the PM2 cluster, used to offset the reload schedules. Defaults to 0. */
  workerIndex?: number;
}

export function createLookupRegistry(
  db: Knex,
  { logger = SILENT_LOGGER, workerIndex = 0 }: LookupRegistryOptions = {},
): LookupRegistry {
  const badFields = createBadFieldsLookup(db);
  const badNetworks = createBadNetworksLookup(db, logger);
  const badOpeningPhrases = createBadOpeningPhrasesLookup(db);
  const badPhrases = createBadPhrasesLookup(db);
  const badWebHosts = createBadWebHostsLookup(db);
  const badWholeMessages = createBadWholeMessagesLookup(db);
  const badWords = createBadWordsLookup(db, logger);
  const blockedEmails = createBlockedEmailsLookup(db);
  const countries = createCountriesLookup(db);
  const datacenterAsns = createDatacenterAsnsLookup(db);
  const patternRules = createPatternRulesLookup(db, logger);
  const regexTests = createRegexTestsLookup(db, logger);
  const salutations = createSalutationsLookup(db);
  const trustedWebHosts = createTrustedWebHostsLookup(db);

  const lookups: Lookups = {
    badFields,
    badNetworks,
    badOpeningPhrases,
    badPhrases,
    badWebHosts,
    badWholeMessages,
    badWords,
    blockedEmails,
    countries,
    datacenterAsns,
    patternRules,
    regexTests,
    salutations,
    trustedWebHosts,
  };

  const reloadables: ReloadableLookup[] = [
    badFields,
    badNetworks,
    badOpeningPhrases,
    badPhrases,
    badWebHosts,
    badWholeMessages,
    badWords,
    blockedEmails,
    countries,
    datacenterAsns,
    patternRules,
    regexTests,
    salutations,
    trustedWebHosts,
  ];

  let tasks: ScheduledTask[] = [];

  const reloadOne = async (lookup: ReloadableLookup): Promise<LookupLoadResult> => {
    try {
      return { name: lookup.name, count: await lookup.reload() };
    } catch (error) {
      throw new LookupLoadError(lookup.name, error);
    }
  };

  return {
    lookups,
    reloadables,

    // All in parallel — they are independent SELECTs and the pool is
    // sized for it, so boot costs one round trip rather than one per lookup.
    loadAll: async () => {
      const results = await Promise.all(reloadables.map(reloadOne));
      for (const result of results) {
        logger.info(`Loaded ${result.name}: ${result.count}`);
      }
      return results;
    },

    start: () => {
      for (const lookup of reloadables) {
        const minutes = RELOAD_MINUTES[lookup.name];

        if (minutes === undefined) {
          continue;
        }

        tasks.push(
          schedule(reloadSchedule(minutes, workerIndex), () => {
            void lookup
              .reload()
              .then((count) => logger.info(`Reloaded ${lookup.name}: ${count}`))
              // A failed reload leaves the previous store serving, so a blip in
              // the database degrades to stale rules rather than to no rules.
              .catch((error: unknown) =>
                logger.error(`Reload failed for ${lookup.name}: ${(error as Error).message}`),
              );
          }),
        );
      }
    },

    stop: () => {
      for (const task of tasks) {
        void task.stop();
      }
      tasks = [];
    },
  };
}
