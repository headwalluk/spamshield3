/** knex reports through the project logger, and a connection failure isn't printed twice. */

import { createDatabase } from '../src/db.js';
import { knexLogTo } from '../src/db/knex-log.js';
import { SILENT_LOGGER, type Logger } from '../src/logger.js';
import { testConfig } from './fakes/app-options.js';

/** A logger that records each entry as `severity: message`. */
function recordingLogger(): { logger: Logger; entries: string[] } {
  const entries: string[] = [];
  const record =
    (severity: string) =>
    (message: string): void => {
      entries.push(`${severity}: ${message}`);
    };
  const logger: Logger = {
    ...SILENT_LOGGER,
    error: record('error'),
    warn: record('warn'),
    info: record('info'),
    debug: record('debug'),
  };
  return { logger, entries };
}

describe('a failed query', () => {
  it('keeps the values it was given out of its error', async () => {
    const db = createDatabase({ ...testConfig().db }, SILENT_LOGGER);
    // Stands in for the driver, so that the query itself fails without a database.
    const client = db.client as {
      acquireConnection: () => Promise<object>;
      releaseConnection: () => Promise<void>;
      _query: () => Promise<never>;
    };
    client.acquireConnection = () => Promise.resolve({ __knexUid: 'test' });
    client.releaseConnection = () => Promise.resolve();
    client._query = () => Promise.reject(new Error('refused'));

    const failure = await db('api_keys')
      .where({ key: 'SYNTHETIC-KEY' })
      .then(
        () => null,
        (error: Error) => error,
      );
    await db.destroy();
    expect(failure?.message).toContain('`key` = ?');
    expect(`${failure?.message} ${failure?.stack}`).not.toContain('SYNTHETIC-KEY');
  });
});

describe('knexLogTo', () => {
  it('keeps the severity of ordinary messages', () => {
    const { logger, entries } = recordingLogger();
    const log = knexLogTo(logger);
    log.warn?.('a warning');
    log.error?.('an error');
    expect(entries).toEqual(['warn: a warning', 'error: an error']);
  });

  it('logs a real connection failure at debug only, and the caller still gets the error', async () => {
    const { logger, entries } = recordingLogger();
    // Port 1 is privileged and unused, so the connection is refused at once.
    const db = createDatabase({ ...testConfig().db, host: '127.0.0.1', port: 1 }, logger);
    await expect(db.raw('SELECT 1')).rejects.toThrow('ECONNREFUSED');
    await db.destroy();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatch(/^debug: Acquire connection error:/);
  });
});
