/** The housekeeping that `ss3 db clean` and the nightly blocklist job share. */

import type { Knex } from 'knex';
import { runHousekeeping } from '../src/db/housekeeping.js';

describe('runHousekeeping', () => {
  it('purges, then scrubs: the nightly job relies on both', async () => {
    const steps: string[] = [];
    /** A query that finds nothing, whatever is chained onto it. */
    const emptyQuery = (): unknown =>
      new Proxy(
        Object.assign(() => undefined, {}),
        {
          get: (unusedTarget, property) =>
            property === 'then'
              ? (resolve: (rows: unknown[]) => void) => resolve([])
              : () => emptyQuery(),
        },
      );
    const db = Object.assign(
      (table: string) => {
        steps.push(`read ${table}`);
        return emptyQuery();
      },
      {
        raw: () => {
          steps.push('purge');
          return Promise.resolve([{ affectedRows: 0 }]);
        },
      },
    ) as unknown as Knex;

    await runHousekeeping(
      db,
      {
        retainDays: {} as never,
        classifications: { rawRetentionDays: 30, hashSalt: 'x'.repeat(32) },
      },
      () => undefined,
      () => undefined,
    );
    expect(steps[0]).toBe('purge');
    expect(steps.slice(-2)).toEqual(['read classifications', 'read classifications']);
  });
});
