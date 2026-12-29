/**
 * admin/review-state.ts — which `recent_messages` rows have been dismissed.
 *
 * A JSON file local to the machine running the CLI, the equivalent of the
 * WordPress transient the old admin page used. Ids of rows that
 * housekeeping has since purged are pruned on every save.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REVIEW_STATE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'var',
  'message-review.json',
);

interface ReviewStateFile {
  dismissed: number[];
}

export interface ReviewState {
  readonly path: string;
  readonly dismissed: Set<number>;
}

/** Read the state file; a missing file is an empty state, a malformed one is an error. */
export function loadReviewState(path: string = DEFAULT_REVIEW_STATE_PATH): ReviewState {
  const dismissed = new Set<number>();

  if (existsSync(path)) {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ReviewStateFile>;
    if (!Array.isArray(parsed.dismissed)) {
      throw new Error(`${path} has no "dismissed" array — fix or delete it`);
    }
    for (const messageId of parsed.dismissed) {
      if (Number.isInteger(messageId)) {
        dismissed.add(messageId);
      }
    }
  }

  return { path, dismissed };
}

/** Write the state file atomically, dropping ids below `oldestLiveId`. */
export function saveReviewState(state: ReviewState, oldestLiveId: number | null): void {
  const kept = [...state.dismissed]
    .filter((messageId) => oldestLiveId === null || messageId >= oldestLiveId)
    .sort((left, right) => left - right);

  const temporaryPath = `${state.path}.tmp`;
  mkdirSync(dirname(state.path), { recursive: true });
  writeFileSync(temporaryPath, `${JSON.stringify({ dismissed: kept }, null, 2)}\n`);
  renameSync(temporaryPath, state.path);
}
