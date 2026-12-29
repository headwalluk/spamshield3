/** `ss3` when whatever reads its output stops early, as `| head` does. */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_CODES } from '../src/cli/exit-codes.js';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('ss3 with its output closed', () => {
  it('exits with the documented code and prints no stack trace', async () => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(projectRoot, 'src', 'cli', 'index.ts'), '--help'],
      {
        cwd: projectRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: '/usr/bin:/bin',
          SS3_DB_NAME: 'unused',
          SS3_DB_USER: 'unused',
          SS3_DB_PASSWORD: 'unused',
          SS3_CLASSIFICATION_HASH_SALT: 'test-salt-0123456789abcdef0123456789abcdef',
        },
      },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdout.destroy();
    const [code] = (await once(child, 'close')) as [number | null];
    expect(stderr).not.toContain('EPIPE');
    expect(code).toBe(EXIT_CODES.outputClosed);
  });
});
