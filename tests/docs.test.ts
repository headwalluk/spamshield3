/**
 * The docs keep up with the code: every setting, command, exit code and legacy route is documented,
 * and every relative link and code citation leads somewhere.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command } from 'commander';
import { EXIT_CODES } from '../src/cli/exit-codes.js';
import { buildProgram } from '../src/cli/program.js';
import { KNOWN_SETTINGS } from '../src/config.js';
import { createDatabase } from '../src/db.js';
import { ROUTE_TIERS } from '../src/http/guards.js';
import { SILENT_LOGGER } from '../src/logger.js';
import { testConfig } from './fakes/app-options.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docsDirectory = join(projectRoot, 'docs');
const docNames = readdirSync(docsDirectory).filter((name) => name.endsWith('.md'));

/** Exit codes the table defines but no command sets yet. */
const UNUSED_EXIT_CODES: readonly number[] = [EXIT_CODES.notReady];

/** Read a file by its path from the project root. */
function read(path: string): string {
  return readFileSync(join(projectRoot, path), 'utf8');
}

/** A page's text without its fenced code blocks. */
function proseOf(text: string): string {
  return text.replace(/^```[\s\S]*?^```$/gm, '');
}

/** GitHub's anchor for a heading. */
function anchorOf(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Every heading in a page. */
function headingsOf(text: string): string[] {
  return [...proseOf(text).matchAll(/^#{1,6} (.+)$/gm)].map((match) => match[1]!);
}

/** Every TypeScript file under a directory, as paths from the project root. */
function sourceFilesIn(directory: string): string[] {
  return readdirSync(join(projectRoot, directory), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => join(directory, name));
}

/** Every `group command` pair, with the command's long options. */
function listCommands(): Array<{ name: string; options: string[] }> {
  const config = testConfig();
  const program = buildProgram({
    config,
    logger: SILENT_LOGGER,
    db: createDatabase(config.db, SILENT_LOGGER),
  });
  return program.commands.flatMap((group: Command) =>
    group.commands.map((command: Command) => ({
      name: `${group.name()} ${command.name()}`,
      options: command.options.map((option) => option.long ?? option.flags),
    })),
  );
}

describe('docs/configuration.md', () => {
  it('has a row for every setting, and for nothing else', () => {
    const documented = [...read('docs/configuration.md').matchAll(/^\| `(SS[23]_\w+)`/gm)].map(
      (match) => match[1]!,
    );
    expect(documented.sort()).toEqual([...KNOWN_SETTINGS].sort());
  });
});

describe('docs/cli.md', () => {
  const page = read('docs/cli.md');

  it('has a row for every command, and for nothing else', () => {
    const documented = [...page.matchAll(/^\| `ss3 ([a-z-]+ [a-z0-9-]+)/gm)].map(
      (match) => match[1]!,
    );
    expect(documented.sort()).toEqual(
      listCommands()
        .map((command) => command.name)
        .sort(),
    );
  });

  it('names every option', () => {
    const missing = listCommands().flatMap((command) =>
      command.options
        .filter((option) => !new RegExp(`${option}(?![\\w-])`).test(page))
        .map((option) => `${command.name} ${option}`),
    );
    expect(missing).toEqual([]);
  });

  it('lists every exit code a command can set', () => {
    const documented = [...page.matchAll(/^\| (\d+) \|/gm)].map((match) => Number(match[1]));
    const inUse = Object.values(EXIT_CODES).filter((code) => !UNUSED_EXIT_CODES.includes(code));
    expect(documented).toEqual(inUse.sort((left, right) => left - right));
  });
});

describe('docs/api-legacy.md', () => {
  it('has a row for every legacy route, and for nothing else', () => {
    const documented = [...read('docs/api-legacy.md').matchAll(/^\| `((?:GET|POST) [^`]+)`/gm)].map(
      (match) => match[1]!,
    );
    expect(documented.sort()).toEqual(
      ROUTE_TIERS.map((route) => `${route.method} ${route.path}`).sort(),
    );
  });
});

describe('links and citations', () => {
  it.each(['README.md', ...docNames.map((name) => `docs/${name}`)])(
    '%s links only to files and headings that exist',
    (path) => {
      const broken: string[] = [];
      for (const [, target] of proseOf(read(path)).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (target === undefined || /^https?:/.test(target)) {
          continue;
        }
        const [file = '', anchor] = target.split('#');
        const linkedPath = file === '' ? path : join(dirname(path), file);
        const isFound = existsSync(join(projectRoot, linkedPath));
        if (
          !isFound ||
          (anchor !== undefined && !headingsOf(read(linkedPath)).map(anchorOf).includes(anchor))
        ) {
          broken.push(target);
        }
      }
      expect(broken).toEqual([]);
    },
  );

  it('are indexed: every page is linked from docs/README.md', () => {
    const index = read('docs/README.md');
    const unlisted = docNames.filter(
      (name) => name !== 'README.md' && !index.includes(`(${name})`),
    );
    expect(unlisted).toEqual([]);
  });

  it('in code name pages that exist', () => {
    const cited = ['src', 'tests', 'tools'].flatMap((directory) =>
      sourceFilesIn(directory).flatMap((path) =>
        [...read(path).matchAll(/(?<!ss2's `)docs\/([a-z0-9-]+\.md)/g)].map((match) => ({
          path,
          page: match[1]!,
        })),
      ),
    );
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.filter(({ page }) => !docNames.includes(page))).toEqual([]);
  });
});
