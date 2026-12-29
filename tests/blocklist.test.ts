/**
 * Blocklist tests: parsing the public lists, failed imports, deciding each address, and the purges.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Knex } from 'knex';
import {
  collectAddresses,
  extractAddresses,
  importBlocklist,
  type RblSource,
} from '../src/blocklist/import.js';
import {
  ALWAYS_ALLOW_REASON,
  classifyBlocklistRows,
  formatNotBlocked,
  type BlocklistRow,
} from '../src/blocklist/create.js';
import { buildPurges } from '../src/db/housekeeping.js';

const silentLogger = { info: () => {}, error: () => {} };

describe('extractAddresses', () => {
  const source = (kind: RblSource['kind'], decompress?: RblSource['decompress']): RblSource => ({
    name: 'test',
    url: 'https://example.invalid/list',
    kind,
    ...(decompress ? { decompress } : {}),
  });

  it('lines: keeps every non-empty trimmed line verbatim', () => {
    const body = Buffer.from('1.2.3.4\r\n\n  2001:db8::1  \n# a comment\n');
    expect(extractAddresses(source('lines'), body)).toEqual([
      '1.2.3.4',
      '2001:db8::1',
      '# a comment',
    ]);
  });

  it('ipv4: keeps only lines that are exactly an IPv4 address', () => {
    const body = Buffer.from('1.2.3.4\n1.2.3.4 extra\n2001:db8::1\n10.0.0.1\n');
    expect(extractAddresses(source('ipv4'), body)).toEqual(['1.2.3.4', '10.0.0.1']);
  });

  it('urls: takes the IPv4 host of http(s) lines only', () => {
    const body = Buffer.from(
      'http://5.6.7.8/bin.sh\nhttps://9.9.9.9:8080/x\nhttp://evil.example/x\nftp://1.1.1.1/\n',
    );
    expect(extractAddresses(source('urls'), body)).toEqual(['5.6.7.8', '9.9.9.9']);
  });

  it('firstcol: keeps a first column that contains an IPv4, after gunzip', () => {
    const body = gzipSync(Buffer.from('1.2.3.4 # scanner\nhost 5.6.7.8\n9.9.9.9/32\tlisted\n'));
    expect(extractAddresses(source('firstcol', 'gzip'), body)).toEqual(['1.2.3.4', '9.9.9.9/32']);
  });
});

describe('collectAddresses / importBlocklist', () => {
  const sources: RblSource[] = [
    { name: 'first', url: 'first', kind: 'lines' },
    { name: 'broken', url: 'broken', kind: 'lines' },
    { name: 'second', url: 'second', kind: 'lines' },
  ];
  const bodies: Record<string, string> = {
    first: '9.9.9.9\n127.0.0.1\n1.1.1.1\n',
    second: '1.1.1.1\n0.0.0.0\n10.0.0.2\n',
  };
  const fetchSource = (url: string): Promise<Buffer> =>
    url in bodies
      ? Promise.resolve(Buffer.from(bodies[url]!))
      : Promise.reject(new Error('HTTP 410'));

  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'ss3-blocklist-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('combines, de-duplicates, drops the excluded pair, and records a failed source', async () => {
    const result = await collectAddresses({
      dryRun: true,
      sideloadFile: '',
      sources,
      fetchSource,
      logger: silentLogger,
    });

    expect(result.addresses).toEqual(['1.1.1.1', '10.0.0.2', '9.9.9.9']);
    expect(result.sourceResults.map((source) => [source.name, source.ok])).toEqual([
      ['first', true],
      ['broken', false],
      ['second', true],
    ]);
    expect(result.sourceResults[1]!.error).toBe('HTTP 410');
  });

  it('never downloads a disabled source', async () => {
    const fetchedUrls: string[] = [];
    const result = await collectAddresses({
      dryRun: true,
      sideloadFile: '',
      sources: [{ ...sources[0]!, isDisabled: true }, sources[2]!],
      fetchSource: (url) => {
        fetchedUrls.push(url);
        return fetchSource(url);
      },
      logger: silentLogger,
    });

    expect(fetchedUrls).toEqual([sources[2]!.url]);
    expect(result.sourceResults.map((sourceResult) => sourceResult.name)).toEqual(['second']);
  });

  it('folds in the sideload file', async () => {
    const sideloadFile = join(directory, 'sideload.txt');
    writeFileSync(sideloadFile, '8.8.4.4\n\n127.0.0.1\n');

    const result = await collectAddresses({
      dryRun: true,
      sideloadFile,
      sources: [],
      fetchSource,
      logger: silentLogger,
    });

    expect(result.addresses).toEqual(['8.8.4.4']);
  });

  it('refuses to touch the table when every source failed', async () => {
    const untouchable = (() => {
      throw new Error('the database must not be reached');
    }) as unknown as Knex;

    await expect(
      importBlocklist(untouchable, {
        dryRun: false,
        sideloadFile: '',
        sources: [sources[1]!],
        fetchSource,
        logger: silentLogger,
      }),
    ).rejects.toThrow(/No blocklist sources downloaded successfully/);
  });
});

describe('classifyBlocklistRows', () => {
  const row = (address: string, totals: Partial<BlocklistRow> = {}): BlocklistRow => ({
    address,
    alwaysAllow: 0,
    totalSpams: '0',
    totalFailedLogins: '0',
    totalVulnProbes: '0',
    totalNetworkAbuses: '0',
    totalHardBlocks: '0',
    ...totals,
  });
  const allowRow = (address: string): BlocklistRow => row(address, { alwaysAllow: 1 });
  const hardBlock = (address: string): BlocklistRow => row(address, { totalHardBlocks: 1 });
  const notTrusted = (): string | null => null;

  it('blocks a hard block, and abuse at the 5-point threshold', () => {
    const decision = classifyBlocklistRows(
      [
        hardBlock('1.1.1.1'),
        row('2.2.2.2', { totalVulnProbes: '4', totalNetworkAbuses: '1' }),
        row('3.3.3.3', { totalVulnProbes: '4', totalFailedLogins: '3' }),
        row('4.4.4.4', { totalVulnProbes: '4', totalFailedLogins: '4' }),
      ],
      notTrusted,
      [],
    );

    // 4 + 3 × 0.3 = 4.9 stays off; 4 + 4 × 0.3 = 5.2 goes on.
    expect(decision.blocked).toEqual(['1.1.1.1', '2.2.2.2', '4.4.4.4']);
  });

  it('never blocks on spam alone (abuseThresholds.spam is unused, as in ss2)', () => {
    const decision = classifyBlocklistRows([row('5.5.5.5', { totalSpams: '500' })], notTrusted, []);
    expect(decision.blocked).toEqual([]);
  });

  it('never writes an always-allowed address, whatever order its rows arrive in', () => {
    for (const rows of [
      [allowRow('6.6.6.6'), hardBlock('6.6.6.6'), row('6.6.6.6', { totalVulnProbes: '9' })],
      [hardBlock('6.6.6.6'), row('6.6.6.6', { totalVulnProbes: '9' }), allowRow('6.6.6.6')],
    ]) {
      const decision = classifyBlocklistRows(rows, notTrusted, []);

      expect(decision.blocked).toEqual([]);
      expect(decision.notBlockedCounts.get(ALWAYS_ALLOW_REASON)).toBe(1);
      // Left out of the file only; its ip_log history is kept.
      expect(decision.toUnblock).toEqual([]);
    }
  });

  it('matches an always-allowed IPv6 address however it is spelled', () => {
    const decision = classifyBlocklistRows(
      [allowRow('2001:DB8:0:0:0:0:0:1'), hardBlock('2001:db8::1'), hardBlock('2001:db8::2')],
      notTrusted,
      [],
    );

    expect(decision.blocked).toEqual(['2001:db8::2']);
  });

  it('never writes a trusted or always-allowed address, across every row order', () => {
    const rows = [
      allowRow('6.6.6.6'),
      hardBlock('6.6.6.6'),
      hardBlock('66.249.66.1'),
      row('66.249.66.1', { totalVulnProbes: '9' }),
      hardBlock('8.8.8.8'),
      row('9.9.9.9', { totalNetworkAbuses: '5' }),
    ];
    const permutations = (remaining: BlocklistRow[]): BlocklistRow[][] =>
      remaining.length <= 1
        ? [remaining]
        : remaining.flatMap((first, index) =>
            permutations([...remaining.slice(0, index), ...remaining.slice(index + 1)]).map(
              (rest) => [first, ...rest],
            ),
          );
    const trusted = (address: string): string | null =>
      address.startsWith('66.249.') ? 'Googlebot' : null;

    for (const ordering of permutations(rows)) {
      const decision = classifyBlocklistRows(ordering, trusted, []);
      expect([...decision.blocked].sort()).toEqual(['8.8.8.8', '9.9.9.9']);
    }
  });

  it('exempts trusted addresses, queues them for ip_log removal, and tallies the provider', () => {
    const decision = classifyBlocklistRows(
      [hardBlock('66.249.66.1'), row('66.249.66.1', { totalVulnProbes: '9' })],
      (address) => (address.startsWith('66.249.') ? 'Googlebot' : null),
      ['Googlebot', 'Stripe API'],
    );

    expect(decision.blocked).toEqual([]);
    expect(decision.toUnblock).toEqual(['66.249.66.1']);
    expect(Object.fromEntries(decision.notBlockedCounts)).toEqual({
      [ALWAYS_ALLOW_REASON]: 0,
      Googlebot: 1,
      'Stripe API': 0,
    });
  });

  it('skips invalid addresses and NULL totals, and writes each address once', () => {
    const decision = classifyBlocklistRows(
      [
        hardBlock('not-an-address'),
        row('7.7.7.7', { totalHardBlocks: null, totalVulnProbes: '9' }),
        hardBlock('8.8.8.8'),
        hardBlock('8.8.8.8'),
      ],
      notTrusted,
      [],
    );

    // A NULL SUM is NaN: it fails the "no activity" test *and* every threshold.
    expect(decision.blocked).toEqual(['7.7.7.7', '8.8.8.8']);
    expect(decision.totalRowCount).toBe(4);
  });

  it('formats the tally highest first, ties alphabetical, aligned', () => {
    expect(
      formatNotBlocked(
        new Map([
          ['Zeta', 1],
          ['Always allow list', 0],
          ['Alpha', 1],
          ['Cloudflare', 36],
        ]),
      ),
    ).toEqual([
      '  Cloudflare        : 36',
      '  Alpha             :  1',
      '  Zeta              :  1',
      '  Always allow list :  0',
    ]);
  });
});

describe('buildPurges', () => {
  it('runs ss2’s purges in ss2’s order with the configured windows bound', () => {
    const purges = buildPurges({
      messages: 4,
      spam: 46,
      networkAbuse: 91,
      vulnProbes: 92,
      failedLogins: 47,
      hardBlocks: 101,
      apiCallLog: 90,
    });

    expect(purges.map((purge) => [purge.label, purge.bindings])).toEqual([
      ['Purge expired always-allow', []],
      ['Purge old messages', [4]],
      ['Purge old spam', [46]],
      ['Purge old network abuse', [91]],
      ['Purge old vulnerability probes', [92]],
      ['Purge old failed logins', [47]],
      ['Purge old hard blocks', [101]],
      ['Purge old API call log', [90]],
    ]);
    expect(purges.every((purge) => !/\$\{|\d+ DAY/.test(purge.sql))).toBe(true);
  });
});
