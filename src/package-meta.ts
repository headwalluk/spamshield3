/**
 * package-meta.ts — the package name and version, read once from package.json.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const packageMeta = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { name: string; version: string };
