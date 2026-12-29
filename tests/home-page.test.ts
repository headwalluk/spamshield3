/**
 * Landing-page tests — `Accept` negotiation on `GET /` and both database states.
 */

import type { FastifyInstance } from 'fastify';
import type { Knex } from 'knex';
import { buildApp } from '../src/app.js';
import { testAppOptions } from './fakes/app-options.js';
import { prefersHtml } from '../src/http/home-page.js';

const BROWSER_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8';

/** A knex stand-in whose `raw` resolves, or rejects with `failure`. */
function fakeDatabase(failure?: Error): Knex {
  return {
    raw: async () => {
      if (failure) {
        throw failure;
      }
      return [];
    },
  } as unknown as Knex;
}

describe('prefersHtml', () => {
  it.each([
    ['a browser', BROWSER_ACCEPT, true],
    ['explicit text/html', 'text/html', true],
    ['text/* over */*', 'text/*, */*;q=0.1', true],
    ['a bare curl', '*/*', false],
    ['HTTPie', 'application/json, */*;q=0.5', false],
    ['JSON ranked above HTML', 'text/html;q=0.5, application/json', false],
    ['an equal tie', 'text/html, application/json', false],
    ['no header', undefined, false],
    ['an empty header', '', false],
    ['a malformed header', 'garbage', false],
  ])('%s', (unusedLabel, acceptHeader, expected) => {
    expect(prefersHtml(acceptHeader)).toBe(expected);
  });
});

describe('GET /', () => {
  let app: FastifyInstance;

  afterEach(async () => {
    await app.close();
  });

  it('serves the JSON banner to a non-browser client', async () => {
    app = buildApp({ ...testAppOptions(), database: fakeDatabase() });
    const response = await app.inject({ method: 'GET', url: '/', headers: { accept: '*/*' } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ name: 'SpamShield 3', status: 'ok' });
  });

  it('serves the landing page to a browser while the database is up', async () => {
    app = buildApp({ ...testAppOptions(), database: fakeDatabase() });
    const response = await app.inject({
      method: 'GET',
      url: '/',
      headers: { accept: BROWSER_ACCEPT },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^text\/html/);
    expect(response.headers['content-security-policy']).toContain("default-src 'none'");
    expect(response.body).toContain('API operational');
    expect(response.body).toContain('href="https://spamshield.cloud/"');
  });

  it('reports the outage and answers 503 while the database is down', async () => {
    app = buildApp({
      ...testAppOptions(),
      database: fakeDatabase(new Error('connection refused')),
    });
    const response = await app.inject({
      method: 'GET',
      url: '/',
      headers: { accept: BROWSER_ACCEPT },
    });

    expect(response.statusCode).toBe(503);
    expect(response.body).toContain('Database unavailable');
    expect(response.body).not.toContain('connection refused');
  });

  it('loads nothing from a third party', async () => {
    app = buildApp({ ...testAppOptions(), database: fakeDatabase() });
    const response = await app.inject({
      method: 'GET',
      url: '/',
      headers: { accept: BROWSER_ACCEPT },
    });

    expect(response.body).not.toMatch(/https?:\/\/(?!spamshield\.cloud\/)/);
    expect(response.headers['content-security-policy']).toContain("font-src 'self'");
    expect(response.headers['content-security-policy']).toContain("img-src 'self'");
    expect(response.body).toContain('src="/images/spamshield-logo.svg"');
  });
});

describe('landing-page assets', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = buildApp({ ...testAppOptions(), database: fakeDatabase() });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['/fonts/ibm-plex-sans-regular.woff2', 'font/woff2', 'wOF2'],
    ['/fonts/ibm-plex-sans-semibold.woff2', 'font/woff2', 'wOF2'],
    ['/images/spamshield-logo.svg', 'image/svg+xml', '<svg'],
    ['/images/spamshield-icon.svg', 'image/svg+xml', '<svg'],
  ])('serves %s as a cacheable %s', async (urlPath, contentType, magicBytes) => {
    const response = await app.inject({ method: 'GET', url: urlPath });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe(contentType);
    expect(response.headers['cache-control']).toBe('public, max-age=604800');
    expect(response.rawPayload.subarray(0, 4).toString('latin1')).toBe(magicBytes);
  });

  it.each([
    '/fonts/missing.woff2',
    '/fonts/OFL-ibm-plex-sans.txt',
    '/fonts/..%2F..%2Fpackage.json',
    '/fonts/__proto__',
    '/fonts/plus-jakarta-sans.woff2',
    '/images/spamshield-mark.svg',
  ])('404s %s', async (urlPath) => {
    const response = await app.inject({ method: 'GET', url: urlPath });

    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
