/** Backup and restore report every way the child program can fail, and leave no partial backup. */

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { dumpToFile, loadFromFile, type DumpCommand } from '../src/db/dump.js';

const ENVIRONMENT = { PATH: '/usr/bin:/bin' };

let directory: string;
let file: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'ss3-dump-'));
  file = join(directory, 'backup.sql.gz');
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A shell script standing in for mysqldump or mysql. */
function script(source: string): DumpCommand {
  return { program: 'sh', args: ['-c', source], env: ENVIRONMENT };
}

describe('dumpToFile', () => {
  it('writes the output, compressed', async () => {
    await dumpToFile(script('echo "CREATE TABLE example"'), file);
    expect(gunzipSync(readFileSync(file)).toString()).toBe('CREATE TABLE example\n');
  });

  it('lets only the owner read the file', async () => {
    await dumpToFile(script('echo data'), file);
    expect((statSync(file).mode & 0o777).toString(8)).toBe('600');
  });

  it('refuses a file that exists, and leaves it alone', async () => {
    writeFileSync(file, 'an earlier backup');
    await expect(dumpToFile(script('echo data; exit 2'), file)).rejects.toThrow('EEXIST');
    expect(readFileSync(file, 'utf8')).toBe('an earlier backup');
  });

  it('fails and removes the file when the program is killed part-way', async () => {
    await expect(dumpToFile(script('echo partial; kill -9 $$'), file)).rejects.toThrow(
      'sh was killed by SIGKILL',
    );
    expect(existsSync(file)).toBe(false);
  });

  it('fails with what the program printed, and removes the file', async () => {
    await expect(
      dumpToFile(script('echo partial; echo "Access denied" >&2; exit 2'), file),
    ).rejects.toThrow('sh exited with code 2: Access denied');
    expect(existsSync(file)).toBe(false);
  });

  it('fails when the program is not installed', async () => {
    const missing = { program: 'no-such-program', args: [], env: ENVIRONMENT };
    await expect(dumpToFile(missing, file)).rejects.toThrow('ENOENT');
    expect(existsSync(file)).toBe(false);
  });

  it('fails when the file cannot be written', async () => {
    await expect(
      dumpToFile(script('echo data'), join(directory, 'absent', 'backup.sql.gz')),
    ).rejects.toThrow('ENOENT');
  });
});

describe('loadFromFile', () => {
  it('feeds the dump to the program with foreign key checks off', async () => {
    const received = join(directory, 'received.sql');
    writeFileSync(file, gzipSync('INSERT 1;'));
    await loadFromFile(script(`cat > '${received}'`), file);
    expect(readFileSync(received, 'utf8')).toBe(
      'SET FOREIGN_KEY_CHECKS=0;\nINSERT 1;\nSET FOREIGN_KEY_CHECKS=1;\n',
    );
  });

  it('fails when the program is killed', async () => {
    writeFileSync(file, gzipSync('INSERT 1;'));
    await expect(loadFromFile(script('cat > /dev/null; kill -9 $$'), file)).rejects.toThrow(
      'sh was killed by SIGKILL',
    );
  });

  it('fails when the program stops reading early, and says why', async () => {
    writeFileSync(file, gzipSync('x'.repeat(5_000_000)));
    await expect(loadFromFile(script('echo "Unknown database" >&2; exit 1'), file)).rejects.toThrow(
      'sh exited with code 1: Unknown database',
    );
  });

  it('fails on a damaged backup', async () => {
    writeFileSync(file, gzipSync('x'.repeat(5_000_000)).subarray(0, 1000));
    await expect(loadFromFile(script('cat > /dev/null'), file)).rejects.toThrow(
      'unexpected end of file',
    );
  });
});
