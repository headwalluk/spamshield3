/**
 * home-page.ts — the public landing page served to browsers at `GET /`.
 *
 * The CSS is inline. The logo (in `assets/`) and the brand
 * fonts are self-hosted: see `loadHomePageAssets`. Every interpolated value is a
 * build-time constant, so there is no untrusted input to escape.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Both resolve the same from `src/http` under tsx and `dist/http` after a build;
// the build copies `src/data`, and `assets/` sits at the project root.
const FONTS_DIR = resolve(here, '..', 'data', 'fonts');
const ASSETS_DIR = resolve(here, '..', '..', 'assets');

/** A file served from memory at a fixed URL path. */
export interface StaticAsset {
  body: Buffer;
  contentType: string;
}

/** URL path → source file and type, for every file the landing page loads. */
const STATIC_ASSET_SOURCES: ReadonlyArray<[string, string, string]> = [
  [
    '/fonts/ibm-plex-sans-regular.woff2',
    resolve(FONTS_DIR, 'ibm-plex-sans-regular.woff2'),
    'font/woff2',
  ],
  [
    '/fonts/ibm-plex-sans-semibold.woff2',
    resolve(FONTS_DIR, 'ibm-plex-sans-semibold.woff2'),
    'font/woff2',
  ],
  ['/images/spamshield-logo.svg', resolve(ASSETS_DIR, 'spamshield-logo.svg'), 'image/svg+xml'],
  ['/images/spamshield-icon.svg', resolve(ASSETS_DIR, 'spamshield-icon.svg'), 'image/svg+xml'],
];

/** Parsed `Accept` media range. */
interface MediaRange {
  type: string;
  subtype: string;
  quality: number;
}

export interface HomePageOptions {
  /** The API's package version; omitted from the page when absent. */
  apiVersion?: string;
  /** Result of the database readiness check. */
  isDatabaseHealthy: boolean;
}

/** The main public website. */
export const MAIN_SITE_URL = 'https://spamshield.cloud/';

/** CSP for the page: inline styles, and same-origin fonts, logo and icon. */
export const HOME_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Reads the landing page's fonts and logo into memory, keyed by URL path. */
export function loadHomePageAssets(): Map<string, StaticAsset> {
  return new Map(
    STATIC_ASSET_SOURCES.map(([urlPath, filePath, contentType]) => [
      urlPath,
      { body: readFileSync(filePath), contentType },
    ]),
  );
}

/** Parses an `Accept` header into media ranges, defaulting a missing or bad `q` to 1. */
function parseAccept(acceptHeader: string): MediaRange[] {
  const ranges: MediaRange[] = [];
  for (const part of acceptHeader.split(',')) {
    const [mediaType = '', ...parameters] = part.trim().toLowerCase().split(';');
    const [type = '', subtype = ''] = mediaType.trim().split('/');
    if (!type || !subtype) {
      continue;
    }
    const qualityParameter = parameters
      .map((parameter) => parameter.trim())
      .find((parameter) => parameter.startsWith('q='));
    const parsedQuality = qualityParameter ? Number(qualityParameter.slice(2)) : 1;
    ranges.push({ type, subtype, quality: Number.isFinite(parsedQuality) ? parsedQuality : 1 });
  }
  return ranges;
}

/** Quality the most specific matching range assigns to `type/subtype`, or 0. */
function qualityFor(ranges: MediaRange[], type: string, subtype: string): number {
  let bestSpecificity = -1;
  let quality = 0;
  for (const range of ranges) {
    let specificity = -1;
    if (range.type === type && range.subtype === subtype) {
      specificity = 2;
    } else if (range.type === type && range.subtype === '*') {
      specificity = 1;
    } else if (range.type === '*' && range.subtype === '*') {
      specificity = 0;
    }
    if (specificity > bestSpecificity) {
      bestSpecificity = specificity;
      quality = range.quality;
    }
  }
  return quality;
}

/** True only when `Accept` ranks HTML strictly above JSON, as ss2's `req.accepts(['json', 'html'])`. */
export function prefersHtml(acceptHeader: string | undefined): boolean {
  let result = false;
  if (acceptHeader) {
    const ranges = parseAccept(acceptHeader);
    result = qualityFor(ranges, 'text', 'html') > qualityFor(ranges, 'application', 'json');
  }
  return result;
}

/** Renders the landing page. */
export function renderHomePage({ apiVersion, isDatabaseHealthy }: HomePageOptions): string {
  const statusClass = isDatabaseHealthy ? 'status' : 'status status--down';
  const statusText = isDatabaseHealthy ? 'API operational' : 'Database unavailable';
  const versionLine = apiVersion ? `<p class="version">SpamShield 3 · v${apiVersion}</p>` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>SpamShield API</title>
<link rel="icon" type="image/svg+xml" href="/images/spamshield-icon.svg">
<style>
  @font-face { font-family: 'IBM Plex Sans'; font-weight: 400; font-display: swap; src: url(/fonts/ibm-plex-sans-regular.woff2) format('woff2'); }
  @font-face { font-family: 'IBM Plex Sans'; font-weight: 600; font-display: swap; src: url(/fonts/ibm-plex-sans-semibold.woff2) format('woff2'); }
  :root {
    --ss-ink: #17171C;
    --ss-white: #FFFFFF;
    --ss-stone: #F4F3F1;
    --ss-line: #DAD8D4;
    --ss-muted: #5C5B66;
    --ss-highlight: #D3DBFF;
    --ss-neutral-tint: #FDF0C8;
    --ss-font-body: 'IBM Plex Sans', system-ui, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 24px 16px;
    background: var(--ss-stone);
    color: var(--ss-ink);
    font-family: var(--ss-font-body);
    line-height: 1.6;
  }
  main { width: 100%; max-width: 480px; padding: 40px; border: 1px solid var(--ss-line); background: var(--ss-white); }
  .logo { display: inline-block; margin-bottom: 20px; }
  .logo img { display: block; width: 240px; height: auto; }
  .version { margin: 0 0 4px; font-size: 14px; color: var(--ss-muted); }
  .tagline { margin: 0 0 24px; font-size: 17px; }
  .status { margin-bottom: 24px; padding: 10px 14px; background: var(--ss-stone); font-size: 14px; font-weight: 600; }
  .status--down { background: var(--ss-neutral-tint); }
  .links { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .links a { display: block; padding: 11px 12px; border: 1px solid var(--ss-ink); color: var(--ss-ink); font-size: 14px; font-weight: 600; text-align: center; text-decoration: none; }
  .links a.primary { background: var(--ss-ink); color: var(--ss-white); }
  .links a:hover { background: var(--ss-highlight); color: var(--ss-ink); }
  a:focus-visible { outline: 2px solid var(--ss-ink); outline-offset: 3px; }
  @media (max-width: 400px) { main { padding: 28px 20px; } .links { grid-template-columns: 1fr; } }
</style>
</head>
<body>
  <main>
    <a class="logo" href="${MAIN_SITE_URL}">
      <img src="/images/spamshield-logo.svg" width="351" height="64" alt="SpamShield">
    </a>
    ${versionLine}
    <p class="tagline">Spam filtering and IP-reputation API for website contact forms.</p>
    <div class="${statusClass}">${statusText}</div>
    <nav class="links">
      <a class="primary" href="${MAIN_SITE_URL}">spamshield.cloud</a>
      <a href="/health/db">Health check</a>
    </nav>
  </main>
</body>
</html>
`;
}
