/**
 * blocklist/import.ts — download third-party RBLs into `imported_blocklist`.
 *
 * Ported from ss2 `src/cli/blocklist.js` (`importBlocklist`). Sources, parsing
 * and the replace-in-a-transaction are unchanged. See `docs/blocklist.md`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { Knex } from 'knex';

/**
 * How a source's body becomes addresses: `lines` takes every line, `ipv4` only lines that are an
 * address, `urls` the IPv4 host of each URL, and `firstcol` the first column if it holds an address.
 */
export type ExtractionKind = 'lines' | 'ipv4' | 'urls' | 'firstcol';

export interface RblSource {
  name: string;
  url: string;
  kind: ExtractionKind;
  decompress?: 'gzip' | 'zip';
  /** Kept in the list but never downloaded. Remove the flag to re-enable the source. */
  isDisabled?: boolean;
}

export const RBL_SOURCES: readonly RblSource[] = [
  { name: 'blocklist.de', url: 'http://lists.blocklist.de/lists/all.txt', kind: 'lines' },
  {
    name: 'ThreatsHub',
    url: 'https://bitbucket.org/threatshub/th-dfbase/raw/master/data/blacklist-ip/ThreatsHub_Blacklist-ip_DataFeed',
    kind: 'lines',
    isDisabled: true, // See docs/blocklist.md, Sources.
  },
  {
    name: 'neblink',
    url: 'https://www.neblink.net/blocklist/IP-Blocklist-clean.txt',
    kind: 'lines',
  },
  { name: 'greensnow', url: 'https://blocklist.greensnow.co/greensnow.txt', kind: 'lines' },
  {
    name: 'StopForumSpam',
    url: 'https://www.stopforumspam.com/downloads/listed_ip_1.zip',
    kind: 'ipv4',
    decompress: 'zip',
  },
  {
    name: 'IPThreat',
    url: 'https://lists.ipthreat.net/file/ipthreat-lists/threat/threat-90.txt.gz',
    kind: 'firstcol',
    decompress: 'gzip',
  },
];

/** Exact-match lines dropped from every source. */
export const EXCLUDED_ADDRESSES: ReadonlySet<string> = new Set(['127.0.0.1', '0.0.0.0']);

const FETCH_TIMEOUT_MS = 20_000;
const INSERT_CHUNK_SIZE = 10_000;

/** Unanchored, so `firstcol` accepts a column that merely contains an address. */
const CONTAINS_IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const EXACT_IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const URL_IPV4_HOST = /:\/\/((?:\d{1,3}\.){3}\d{1,3})/;

/** The text of a `.zip`, via the system `unzip` (Node has no zip reader). */
function unzipToText(buffer: Buffer, sourceName: string): string {
  const temporaryPath = join(tmpdir(), `ss3-rbl-${process.pid}-${sourceName}.zip`);
  try {
    writeFileSync(temporaryPath, buffer);
    // `unzip -p` writes every archived file to stdout.
    return execFileSync('unzip', ['-p', temporaryPath], {
      maxBuffer: 256 * 1024 * 1024,
    }).toString('utf8');
  } finally {
    if (existsSync(temporaryPath)) {
      unlinkSync(temporaryPath);
    }
  }
}

/** Decompress and parse one downloaded source into candidate addresses. */
export function extractAddresses(source: RblSource, buffer: Buffer): string[] {
  let text: string;
  if (source.decompress === 'gzip') {
    text = gunzipSync(buffer).toString('utf8');
  } else if (source.decompress === 'zip') {
    text = unzipToText(buffer, source.name);
  } else {
    text = buffer.toString('utf8');
  }

  const addresses: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    if (source.kind === 'lines') {
      addresses.push(line);
    } else if (source.kind === 'ipv4') {
      if (EXACT_IPV4.test(line)) {
        addresses.push(line);
      }
    } else if (source.kind === 'urls') {
      const hostMatch = /^https?:/i.test(line) ? URL_IPV4_HOST.exec(line) : null;
      if (hostMatch) {
        addresses.push(hostMatch[1]!);
      }
    } else {
      const firstColumn = line.split(/\s+/)[0];
      if (firstColumn && CONTAINS_IPV4.test(firstColumn)) {
        addresses.push(firstColumn);
      }
    }
  }

  return addresses;
}

/** Fetch a URL into a Buffer, with a timeout. */
export async function fetchBuffer(
  url: string,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

export interface SourceResult {
  name: string;
  ok: boolean;
  parsed?: number;
  kept?: number;
  error?: string;
}

export interface ImportOptions {
  dryRun: boolean;
  sideloadFile: string;
  sources?: readonly RblSource[];
  fetchSource?: (url: string) => Promise<Buffer>;
  logger: { info: (message: string) => void; error: (message: string) => void };
}

export interface ImportResult {
  addresses: string[];
  sourceResults: SourceResult[];
}

/** Download every enabled source, combine and de-duplicate, then sort as ss2 does. */
export async function collectAddresses(options: ImportOptions): Promise<ImportResult> {
  const { logger, sources = RBL_SOURCES, fetchSource = fetchBuffer } = options;
  const combined = new Set<string>();
  const sourceResults: SourceResult[] = [];

  for (const source of sources) {
    if (source.isDisabled) {
      continue;
    }

    try {
      const addresses = extractAddresses(source, await fetchSource(source.url));
      let kept = 0;
      for (const address of addresses) {
        if (!EXCLUDED_ADDRESSES.has(address)) {
          combined.add(address);
          kept += 1;
        }
      }
      logger.info(`Source ${source.name}: ${addresses.length} parsed, ${kept} kept`);
      sourceResults.push({ name: source.name, ok: true, parsed: addresses.length, kept });
    } catch (error) {
      // One dead source must not sink the others; the failure is reported in
      // the run output and in `sourceResults`, and a run with no successful
      // source is refused below.
      logger.error(`Source ${source.name}: FAILED (${(error as Error).message}) - skipping`);
      sourceResults.push({ name: source.name, ok: false, error: (error as Error).message });
    }
  }

  if (options.sideloadFile && existsSync(options.sideloadFile)) {
    let kept = 0;
    for (const rawLine of readFileSync(options.sideloadFile, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line && !EXCLUDED_ADDRESSES.has(line)) {
        combined.add(line);
        kept += 1;
      }
    }
    logger.info(`Sideload ${options.sideloadFile}: ${kept} kept`);
    sourceResults.push({ name: 'sideload', ok: true, kept });
  }

  // ⚠ Default (UTF-16 code unit) sort, as ss2 — not numeric address order.
  return { addresses: [...combined].sort(), sourceResults };
}

/** Replace `imported_blocklist` with the downloaded set, unless every source failed. */
export async function importBlocklist(db: Knex, options: ImportOptions): Promise<ImportResult> {
  const result = await collectAddresses(options);
  const successfulSources = result.sourceResults.filter((source) => source.ok).length;

  options.logger.info(
    `Combined unique addresses: ${result.addresses.length} (from ${successfulSources} source(s))`,
  );

  if (successfulSources === 0) {
    throw new Error(
      'No blocklist sources downloaded successfully - aborting without touching the database',
    );
  }

  if (options.dryRun) {
    options.logger.info('[dry-run] Database not modified.');
  } else {
    await db.transaction(async (transaction) => {
      await transaction('imported_blocklist').delete();
      for (let offset = 0; offset < result.addresses.length; offset += INSERT_CHUNK_SIZE) {
        const chunk = result.addresses
          .slice(offset, offset + INSERT_CHUNK_SIZE)
          .map((address) => ({ address }));
        await transaction('imported_blocklist').insert(chunk);
      }
    });
    options.logger.info(`Replaced imported_blocklist with ${result.addresses.length} address(es).`);
  }

  return result;
}
