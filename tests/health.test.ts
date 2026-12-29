/**
 * Health-route tests. The test database settings point at nothing, so `/health/db` reports a failure.
 */

import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { testAppOptions, testConfig } from './fakes/app-options.js';

describe('health routes', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    // Port 1 is privileged and unused, so a connection is refused at once.
    app = buildApp(testAppOptions(testConfig({ SS3_DB_HOST: '127.0.0.1', SS3_DB_PORT: '1' })));
    app.get('/unexpected', async () => {
      throw Object.assign(new Error('driver text'), { code: 'ER_EXAMPLE' });
    });
    app.get('/refused', async () => {
      throw Object.assign(new Error('a mistake in the request'), { statusCode: 400 });
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves the liveness banner', async () => {
    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ name: 'Spam Shield 3', status: 'ok' });
  });

  it('answers /ping without touching the database', async () => {
    const response = await app.inject({ method: 'GET', url: '/ping' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ message: 'pong' });
  });

  it('says the database is down without saying why', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/db' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      db: 'error',
      message: 'The database did not answer. The log says why.',
    });
  });

  it('404s an unknown route', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope' });

    expect(response.statusCode).toBe(404);
  });

  it('keeps the text of an unexpected error from the caller', async () => {
    const response = await app.inject({ method: 'GET', url: '/unexpected' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal error',
    });
  });

  it('still tells the caller what was wrong with a request', async () => {
    const response = await app.inject({ method: 'GET', url: '/refused' });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: 'a mistake in the request' });
  });
});
