/**
 * ss3 parity — save and describe a parity corpus (`src/parity/corpus.ts`).
 *
 * ⚠ The file holds real names, email addresses and messages, so it defaults into `var/`, which git
 * ignores.
 */

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Command } from 'commander';
import {
  connectSs2,
  exportCorpus,
  summariseCoverage,
  CORPUS_SCHEMA_VERSION,
  type Corpus,
} from '../../parity/corpus.js';
import type { CliContext } from '../context.js';
import { Table } from '../table.js';

const DEFAULT_CORPUS_PATH = resolve(process.cwd(), 'var', 'parity', 'corpus.json');

function humanSize(bytes: number): string {
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function loadCorpus(file: string): Corpus {
  const corpus = JSON.parse(readFileSync(file, 'utf8')) as Corpus;
  if (corpus.schemaVersion !== CORPUS_SCHEMA_VERSION) {
    console.warn(
      `Warning: fixture schemaVersion ${corpus.schemaVersion} != current ${CORPUS_SCHEMA_VERSION} — re-export.`,
    );
  }
  return corpus;
}

/** Row counts, classifier coverage, and what the harness cannot verify. */
function describe(corpus: Corpus, file: string | null): void {
  if (file) console.log(`Fixture:   ${file} (${humanSize(statSync(file).size)})`);
  console.log(
    `Source:    ${corpus.source.database}@${corpus.source.host} ` +
      `(${corpus.source.table}, ss2 v${corpus.source.ss2Version})`,
  );
  console.log(`Exported:  ${corpus.exportedAt}`);
  console.log(`Span:      ${corpus.source.firstEventTime} → ${corpus.source.lastEventTime}`);

  const spam = corpus.records.filter((record) => record.expected.isSpam).length;
  const ham = corpus.records.filter((record) => record.expected.isHam).length;
  const rawSensitive = corpus.records.filter((record) => record.replay.isRawSensitive).length;
  console.log(
    `Rows:      ${corpus.rowCount} (${spam} spam, ${ham} ham, ` +
      `${corpus.rowCount - spam - ham} neutral)`,
  );

  const table = new Table({ head: ['Classifier', 'Rows', 'Non-zero', 'Replay'] });
  for (const [slug, entry] of summariseCoverage(corpus)) {
    const stubbed = corpus.stubbedClassifiers.includes(slug);
    table.push([
      slug,
      String(entry.rows),
      String(entry.nonZero),
      stubbed ? 'injected' : 'recomputed',
    ]);
  }
  console.log(table.toString());

  if (rawSensitive > 0) {
    console.log(
      `${rawSensitive} row(s) flagged isRawSensitive — sanity-checker read the raw body there.`,
    );
  }
  console.log('\nLimitations carried in the fixture:');
  for (const limitation of corpus.limitations) console.log(`  • ${limitation}`);
}

async function runExport(
  context: CliContext,
  file: string,
  limit: number | undefined,
  compact: boolean,
): Promise<void> {
  const { config } = context;
  const db = connectSs2(config.ss2Db, context.logger);
  let corpus: Corpus;
  try {
    console.log(`Reading recent_messages from the frozen ss2 clone...`);
    corpus = await exportCorpus(db, config.ss2Db, limit === undefined ? {} : { limit });
  } finally {
    await db.destroy();
  }

  if (corpus.rowCount === 0) throw new Error('No rows found — is the ss2 clone populated?');

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(corpus, null, compact ? 0 : 2));

  console.log(`Wrote ${corpus.rowCount} record(s) → ${file}\n`);
  describe(corpus, file);
}

export function registerParityCommands(context: CliContext, program: Command): void {
  const parity = program.command('parity').description('Parity-harness tooling');

  parity
    .command('export')
    .description('Snapshot ss2 recent_messages into the frozen parity corpus')
    .option('-o, --out <file>', 'output path', DEFAULT_CORPUS_PATH)
    .option('-n, --limit <n>', 'export at most n rows (smoke test)', (value) => parseInt(value, 10))
    .option('-c, --compact', 'write minified JSON')
    .action(async (opts: { out: string; limit?: number; compact?: boolean }) => {
      await runExport(context, resolve(opts.out), opts.limit, opts.compact ?? false);
    });

  parity
    .command('info')
    .description('Describe an exported corpus (coverage and limitations)')
    .option('-f, --file <file>', 'corpus path', DEFAULT_CORPUS_PATH)
    .action((opts: { file: string }) => {
      const file = resolve(opts.file);
      describe(loadCorpus(file), file);
    });
}
