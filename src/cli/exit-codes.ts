/**
 * cli/exit-codes.ts — the ss3 CLI's exit codes, the house table with sysexits' 78 for bad config.
 */

import { CommanderError } from 'commander';
import { EXIT_CONFIG, operatorError } from '../config/problems.js';

/** Every exit code the CLI sets. */
export const EXIT_CODES = {
  success: 0,
  failure: 1,
  usage: 2,
  refused: 4,
  notReady: 5,
  invalidConfig: EXIT_CONFIG,
  /** 128 + SIGPIPE: whatever was reading the output closed it, as `| head` does. */
  outputClosed: 141,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

/** Exit statuses for a child killed by a signal start here (the shell convention, 128 + n). */
const SIGNAL_EXIT_BASE = 128;

/** The exit code for an error that ended a command, printing it unless commander already has. */
export function exitCodeForError(error: unknown): ExitCode {
  let exitCode: ExitCode;
  if (error instanceof CommanderError) {
    // Commander has written its own help, version or usage message.
    exitCode = error.exitCode === 0 ? EXIT_CODES.success : EXIT_CODES.usage;
  } else if (operatorError(error) !== null) {
    console.error((error as Error).message);
    exitCode = EXIT_CODES.invalidConfig;
  } else {
    console.error(error instanceof Error ? error.message : String(error));
    exitCode = EXIT_CODES.failure;
  }
  return exitCode;
}

/** A child process's exit status as this process's exit code, mapping a signal to 128 + n. */
export function exitCodeForChild(code: number | null, signalNumber: number | undefined): number {
  let exitCode: number;
  if (code !== null) {
    exitCode = code;
  } else if (signalNumber !== undefined) {
    exitCode = SIGNAL_EXIT_BASE + signalNumber;
  } else {
    exitCode = EXIT_CODES.failure;
  }
  return exitCode;
}
