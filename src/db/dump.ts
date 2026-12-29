/**
 * db/dump.ts — runs `mysqldump` into a compressed file, and a compressed file into `mysql`.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

/** A program to run, with its arguments and environment. */
export interface DumpCommand {
  program: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
}

/** Resolve when a child exits with 0. Reject if it fails, is killed by a signal, or can't start. */
function childSuccess(child: ChildProcess, program: string): Promise<void> {
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  return new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        const ending = signal === null ? `exited with code ${code}` : `was killed by ${signal}`;
        reject(new Error([`${program} ${ending}`, stderr.trim()].filter(Boolean).join(': ')));
      }
    });
  });
}

/** Wait for the child and its data to finish, and throw one error naming everything that failed. */
async function finishBoth(childDone: Promise<void>, dataDone: Promise<void>): Promise<void> {
  const outcomes = await Promise.allSettled([childDone, dataDone]);
  const reasons = outcomes
    .filter((outcome) => outcome.status === 'rejected')
    .map((outcome) => outcome.reason as unknown);
  if (reasons.length > 0) {
    const messages = reasons.map((reason) =>
      reason instanceof Error ? reason.message : String(reason),
    );
    throw new Error(messages.join('; '), { cause: reasons[0] });
  }
}

/** Dumps hold personal data and API keys, so only the owner may read them. */
const DUMP_FILE_MODE = 0o600;

/** Write a command's output to a new gzipped file. An incomplete file is removed. */
export async function dumpToFile(command: DumpCommand, file: string): Promise<void> {
  // 'wx' refuses a file that exists, so one backup can't overwrite or remove another.
  const output = await open(file, 'wx', DUMP_FILE_MODE);
  const child = spawn(command.program, command.args, {
    env: command.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await finishBoth(
      childSuccess(child, command.program),
      pipeline(child.stdout, createGzip(), output.createWriteStream()),
    );
  } catch (error) {
    rmSync(file, { force: true });
    throw error;
  }
}

/** Put statements around a dump so tables can be dropped and loaded in any order. */
async function* withoutForeignKeyChecks(
  source: AsyncIterable<Buffer>,
): AsyncGenerator<Buffer | string> {
  yield 'SET FOREIGN_KEY_CHECKS=0;\n';
  yield* source;
  yield '\nSET FOREIGN_KEY_CHECKS=1;\n';
}

/** Feed a gzipped dump to a command. */
export async function loadFromFile(command: DumpCommand, file: string): Promise<void> {
  const child = spawn(command.program, command.args, {
    env: command.env,
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  await finishBoth(
    childSuccess(child, command.program),
    pipeline(createReadStream(file), createGunzip(), withoutForeignKeyChecks, child.stdin),
  );
}
