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
  ['/fonts/inter.woff2', resolve(FONTS_DIR, 'inter.woff2'), 'font/woff2'],
  ['/fonts/jetbrains-mono.woff2', resolve(FONTS_DIR, 'jetbrains-mono.woff2'), 'font/woff2'],
  ['/images/spamshield-logo.webp', resolve(ASSETS_DIR, 'spamshield-logo.webp'), 'image/webp'],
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

/** CSP for the page: inline styles, same-origin fonts and logo, and the data-URI favicon. */
export const HOME_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; " +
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

const SHIELD_PATHS = `<path d="M256 66 436 132C436 296 360 396 256 446 152 396 76 296 76 132Z" fill="#142B3E" stroke="#1E3D56" stroke-width="16" stroke-linejoin="round"/><path d="M204 116 256 96 308 116" fill="none" stroke="#FFF" stroke-opacity=".25" stroke-width="8" stroke-linecap="round"/><path d="M172 256 232 320 344 182" fill="none" stroke="#00E5FF" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>`;

const FAVICON_URI = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${SHIELD_PATHS}</svg>`,
)}`;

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
  const versionLine = apiVersion ? `<p class="version">Spam Shield 3 · v${apiVersion}</p>` : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Spam Shield API</title>
<link rel="icon" href="${FAVICON_URI}">
<style>
  @font-face { font-family: 'Inter'; font-weight: 400 600; font-display: swap; src: url(/fonts/inter.woff2) format('woff2'); }
  @font-face { font-family: 'JetBrains Mono'; font-weight: 400 600; font-display: swap; src: url(/fonts/jetbrains-mono.woff2) format('woff2'); }
  :root {
    --ss-bg: #FFFFFF;
    --ss-bg-alt: #F8FAFC;
    --ss-text: #0F172A;
    --ss-text-soft: #475569;
    --ss-text-muted: #64748B;
    --ss-border: #E2E8F0;
    --ss-accent: #00E5FF;
    --ss-ok-bg: #ECFDF5;
    --ss-ok-border: #A7F3D0;
    --ss-ok-text: #065F46;
    --ss-ok-dot: #10B981;
    --ss-down-bg: #FEF2F2;
    --ss-down-border: #FECACA;
    --ss-down-text: #991B1B;
    --ss-down-dot: #EF4444;
    --font-body: 'Inter', system-ui, -apple-system, sans-serif;
    --font-mono: 'JetBrains Mono', ui-monospace, monospace;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 24px 16px;
    background: var(--ss-bg-alt);
    color: var(--ss-text);
    font-family: var(--font-body);
    line-height: 1.5;
  }
  main { width: 100%; max-width: 480px; padding: 40px; border: 1px solid var(--ss-border); border-radius: 15px; background: var(--ss-bg); text-align: center; }
  .logo { display: inline-block; margin-bottom: 8px; border-radius: 6px; }
  .logo img { display: block; width: 220px; height: auto; }
  .version { margin: 0 0 16px; font-family: var(--font-mono); font-size: 13px; color: var(--ss-text-muted); }
  .tagline { margin: 0 auto 28px; max-width: 34ch; color: var(--ss-text-soft); }
  .status { display: inline-flex; align-items: center; gap: 8px; margin-bottom: 28px; padding: 5px 14px; border: 1px solid var(--ss-ok-border); border-radius: 999px; background: var(--ss-ok-bg); color: var(--ss-ok-text); font-family: var(--font-mono); font-size: 12px; font-weight: 600; }
  .status::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--ss-ok-dot); }
  .status--down { border-color: var(--ss-down-border); background: var(--ss-down-bg); color: var(--ss-down-text); }
  .status--down::before { background: var(--ss-down-dot); }
  .links { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .links a { display: block; padding: 12px; border: 1px solid var(--ss-border); border-radius: 10px; background: var(--ss-bg-alt); color: var(--ss-text); font-size: 14px; font-weight: 500; text-decoration: none; transition: border-color .15s ease, background .15s ease; }
  .links a:hover { border-color: #CBD5E1; background: var(--ss-bg); }
  .links a.primary { border-color: var(--ss-text); background: var(--ss-text); color: var(--ss-bg); }
  .links a.primary:hover { background: #1E293B; }
  a:focus-visible { outline: 2px solid var(--ss-accent); outline-offset: 2px; }
  @media (max-width: 400px) { main { padding: 28px 20px; } .links { grid-template-columns: 1fr; } }
</style>
</head>
<body>
  <main>
    <a class="logo" href="${MAIN_SITE_URL}">
      <img src="/images/spamshield-logo.webp" width="640" height="148" alt="Spam Shield">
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
