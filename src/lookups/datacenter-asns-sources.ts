/**
 * lookups/datacenter-asns-sources.ts — the inputs that generate `src/data/datacenter-asns.json`.
 *
 * Ported from ss2 `scripts/build-datacenter-asns.js`. The runner is
 * `tools/build-datacenter-asns.ts`; see `docs/datacenter-asns.md`.
 */

import { IPVERSE_FEED_URL, parseIpverseFeed } from '../asns/ipverse-feed.js';

export interface AsnEntry {
  asn: number;
  name: string;
}

export interface AsnSource {
  name: string;
  url: string;
  parse: (text: string) => AsnEntry[];
}

/** Embedded list that survives every regeneration, whatever the remote sources do. */
export const CORE_DATACENTER_ASNS: readonly AsnEntry[] = [
  { asn: 16509, name: 'Amazon AWS' },
  { asn: 14618, name: 'Amazon AWS' },
  { asn: 8987, name: 'Amazon AWS (EU)' },
  { asn: 396982, name: 'Google Cloud' },
  { asn: 15169, name: 'Google LLC' },
  { asn: 8075, name: 'Microsoft / Azure' },
  { asn: 8068, name: 'Microsoft' },
  { asn: 16276, name: 'OVH' },
  { asn: 24940, name: 'Hetzner' },
  { asn: 14061, name: 'DigitalOcean' },
  { asn: 63949, name: 'Akamai / Linode' },
  { asn: 20473, name: 'Vultr / The Constant Company' },
  { asn: 9009, name: 'M247' },
  { asn: 51167, name: 'Contabo' },
  { asn: 60781, name: 'LeaseWeb' },
  { asn: 13335, name: 'Cloudflare' },
  { asn: 45102, name: 'Alibaba Cloud' },
  { asn: 132203, name: 'Tencent Cloud' },
  { asn: 55990, name: 'Huawei Cloud' },
  { asn: 12876, name: 'Scaleway / Online SAS' },
  { asn: 984, name: 'Octopus Web Solution Inc' },
  { asn: 152672, name: 'Aiyun (HK) Network' },
  { asn: 48721, name: 'Flyservers S.A.' },
];

/** `ASN,Entity` CSV with a header row; the entity may be quoted and contain commas. */
export function parseAsnCsv(text: string): AsnEntry[] {
  const entries: AsnEntry[] = [];

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^ASN\s*,/i.test(line)) {
      continue;
    }
    const commaIndex = line.indexOf(',');
    const asn = Number.parseInt((commaIndex === -1 ? line : line.slice(0, commaIndex)).trim(), 10);
    if (!Number.isInteger(asn)) {
      continue;
    }
    const name = commaIndex === -1 ? '' : line.slice(commaIndex + 1);
    entries.push({ asn, name: name.trim().replace(/^"|"$/g, '').trim() });
  }

  return entries;
}

/** Lines like `AS45090 # Tencent cloud computing`. */
export function parseAsnList(text: string): AsnEntry[] {
  const entries: AsnEntry[] = [];

  for (const line of text.split(/\r?\n/)) {
    const lineMatch = /^\s*AS(\d+)\s*(?:#\s*(.*))?$/i.exec(line);
    if (lineMatch) {
      entries.push({ asn: Number.parseInt(lineMatch[1]!, 10), name: (lineMatch[2] ?? '').trim() });
    }
  }

  return entries;
}

export const DATACENTER_ASN_SOURCES: readonly AsnSource[] = [
  {
    name: 'brianhama/bad-asn-list',
    url: 'https://raw.githubusercontent.com/brianhama/bad-asn-list/master/bad-asn-list.csv',
    parse: parseAsnCsv,
  },
  {
    name: 'X4BNet/lists_vpn (datacenter)',
    url: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/input/datacenter/ASN.txt',
    parse: parseAsnList,
  },
  {
    name: 'ipverse/as-metadata (hosting, stub or access_provider)',
    url: IPVERSE_FEED_URL,
    parse: (text) => parseIpverseFeed(text).asns,
  },
];

export interface MergeStats {
  label: string;
  total: number;
  added: number;
  filledNames: number;
}

/** Merge entry lists in order, deduped by ASN; the first non-empty name wins. */
export function mergeAsnEntries(
  inputs: readonly { label: string; entries: readonly AsnEntry[] }[],
): { asns: AsnEntry[]; stats: MergeStats[] } {
  const merged = new Map<number, string>();
  const stats: MergeStats[] = [];

  for (const { label, entries } of inputs) {
    let added = 0;
    let filledNames = 0;
    for (const { asn, name } of entries) {
      if (!Number.isInteger(asn) || asn <= 0) {
        continue;
      }
      if (!merged.has(asn)) {
        merged.set(asn, name);
        added += 1;
      } else if (!merged.get(asn) && name) {
        merged.set(asn, name);
        filledNames += 1;
      }
    }
    stats.push({ label, total: entries.length, added, filledNames });
  }

  const asns = [...merged.entries()]
    .map(([asn, name]) => ({ asn, name }))
    .sort((left, right) => left.asn - right.asn);

  return { asns, stats };
}
