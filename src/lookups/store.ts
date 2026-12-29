/**
 * lookups/store.ts — how every rule list is reloaded.
 *
 * The new list is built separately and swapped in when complete, so a request never sees half of one. A
 * failed reload leaves the old list in use.
 */

/** Anything the scheduler can refresh. */
export interface ReloadableLookup {
  readonly name: string;
  /** Rebuild from the database; resolves with the number of rules loaded. */
  reload(): Promise<number>;
  /** Rules currently held — 0 before the first load. Reported by `/health/lookups`. */
  size(): number;
}

export interface LookupStore<Store> extends ReloadableLookup {
  get(): Store;
}

/**
 * The result of shaping a result set: the in-RAM store plus the count to log.
 *
 * `count` is not always `rows.length` — the rule builders drop rows that
 * canonicalise to nothing and de-duplicate, and ss2 logged the count *after*
 * that filtering.
 */
export interface BuiltStore<Store> {
  store: Store;
  count: number;
}

/** The subset of a logger the lookups need. Fastify's logger satisfies it. */
export interface LookupLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** Default for tests and CLI use, where reload chatter is noise. */
export const SILENT_LOGGER: LookupLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * Wrap a query and a pure shaping function into a reloadable store.
 *
 * The split matters for testing: `build` is pure, so every quirk it preserves
 * can be pinned against hand-built rows without a database.
 */
export function createLookupStore<Row, Store>(
  name: string,
  query: () => Promise<Row[]>,
  build: (rows: Row[]) => BuiltStore<Store>,
  empty: Store,
): LookupStore<Store> {
  let current: Store = empty;
  let size = 0;

  return {
    name,
    get: () => current,
    size: () => size,
    reload: async () => {
      const rows = await query();
      const built = build(rows);
      current = built.store;
      size = built.count;
      return built.count;
    },
  };
}

/**
 * Convert a database number to a number, in case a driver or column change returns it as a string.
 */
export function toScore(value: unknown): number {
  const score = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isNaN(score) ? 0 : score;
}

/** MariaDB hands back booleans as 0/1; ss2 tested them with `> 0`. */
export function toFlag(value: unknown): boolean {
  return toScore(value) > 0;
}

/**
 * An empty rule map with no prototype. Use it for every map keyed by text from a request.
 *
 * ⚠ On a plain `{}` the key `constructor` finds a function, which turns the total into NaN and the
 * verdict into Neutral. See `docs/parity.md` (*Prototype keys*).
 */
export function emptyRuleMap<Value>(): Record<string, Value> {
  return Object.create(null) as Record<string, Value>;
}
