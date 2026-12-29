/** Adding to the always-allow list replaces an entry in one step, or leaves it alone. */

import type { Knex } from 'knex';
import { createAllowListManager } from '../src/reputation/allow-list.js';
import type { ReputationEngine } from '../src/reputation/engine.js';

/** A knex stand-in that records each write and whether it was inside a transaction. */
function recordingDb(): { db: Knex; writes: string[]; inserted: Array<Record<string, unknown>> } {
  const writes: string[] = [];
  const inserted: Array<Record<string, unknown>> = [];
  const tableIn = (scope: string) => () => ({
    where: () => ({
      first: () => Promise.resolve(undefined),
      delete: () => {
        writes.push(`${scope} delete`);
        return Promise.resolve(1);
      },
    }),
    insert: (row: Record<string, unknown>) => {
      writes.push(`${scope} insert`);
      inserted.push(row);
      return Promise.resolve([]);
    },
  });
  const db = Object.assign(tableIn('outside'), {
    transaction: (work: (transaction: unknown) => Promise<void>) => work(tableIn('transaction')),
  });
  return { db: db as unknown as Knex, writes, inserted };
}

/** A reputation engine that answers with a country, or fails. */
function reputationThat(answers: boolean): ReputationEngine {
  return {
    getIpAddressReputation: () =>
      answers ? Promise.resolve({ country: 'GB' }) : Promise.reject(new Error('lookup failed')),
  } as unknown as ReputationEngine;
}

describe('addToAllowList', () => {
  it('deletes and inserts in one transaction', async () => {
    const { db, writes, inserted } = recordingDb();
    const allowList = createAllowListManager({ db, reputation: reputationThat(true) });
    await allowList.addToAllowList(1, '203.0.113.7', 'Example.com');
    expect(writes).toEqual(['transaction delete', 'transaction insert']);
    expect(inserted[0]).toMatchObject({ country: 'GB', group: 'example-com' });
  });

  it('writes nothing when the reputation lookup fails', async () => {
    const { db, writes } = recordingDb();
    const allowList = createAllowListManager({ db, reputation: reputationThat(false) });
    await expect(allowList.addToAllowList(1, '203.0.113.7')).rejects.toThrow('lookup failed');
    expect(writes).toEqual([]);
  });

  it('shortens a group name to fit the column', async () => {
    const { db, inserted } = recordingDb();
    const allowList = createAllowListManager({ db, reputation: reputationThat(true) });
    await allowList.addToAllowList(1, '203.0.113.7', 'a'.repeat(150));
    expect(inserted[0]?.['group']).toHaveLength(100);
  });
});
