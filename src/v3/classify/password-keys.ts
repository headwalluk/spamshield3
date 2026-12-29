/**
 * v3/classify/password-keys.ts — removes any key naming a password from a request.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/registration`). No schema has a password key, but a
 * caller can still send one, in `fields` or anywhere else; it is never stored, at any depth.
 */

import { taintedDomainNote } from '../../scoring/classifiers/suspicious-email-address-scanner.js';

/** A key that may hold a password: `pass` anywhere in the name, any case. */
export const PASSWORD_KEY = /pass/i;

/** Whether a value is a plain object. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Copy `value` without password-like keys, collecting the dotted path of each one removed. */
function copyWithout(value: unknown, path: string, dropped: string[]): unknown {
  let copy: unknown = value;
  if (Array.isArray(value)) {
    copy = value.map((item) => copyWithout(item, path, dropped));
  } else if (isPlainObject(value)) {
    const kept: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, child] of Object.entries(value)) {
      const childPath = path === '' ? key : `${path}.${key}`;
      if (PASSWORD_KEY.test(key)) {
        dropped.push(childPath);
        continue;
      }
      kept[key] = copyWithout(child, childPath, dropped);
    }
    copy = { ...kept };
  }
  return copy;
}

/** The request without password-like keys, and the paths that were removed. */
export function withoutPasswordKeys(value: unknown): { value: unknown; droppedPaths: string[] } {
  const droppedPaths: string[] = [];
  const copy = copyWithout(value, '', droppedPaths);
  return { value: copy, droppedPaths };
}

/** Stands in the stored detail for text that held a password. */
export const PASSWORD_TEXT_MARKER = '[not stored: held a password]';

/** A value as the classifiers saw it: text as sent, anything else as JSON. */
function fieldText(value: unknown): string {
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
}

/** Collect the text of every password, and of every value with one inside. True if there was one. */
function collectPasswordTexts(value: unknown, texts: Set<string>): boolean {
  let holdsPassword = false;
  if (Array.isArray(value)) {
    for (const item of value) {
      holdsPassword = collectPasswordTexts(item, texts) || holdsPassword;
    }
  } else if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (PASSWORD_KEY.test(key)) {
        texts.add(fieldText(child));
        holdsPassword = true;
      } else {
        holdsPassword = collectPasswordTexts(child, texts) || holdsPassword;
      }
    }
  }
  if (holdsPassword) {
    texts.add(fieldText(value));
  }
  return holdsPassword;
}

/** Copy `detail`, with each string in `replacements` replaced. */
function replaceTexts(detail: unknown, replacements: ReadonlyMap<string, string>): unknown {
  let copy: unknown = detail;
  if (typeof detail === 'string') {
    copy = replacements.get(detail) ?? detail;
  } else if (Array.isArray(detail)) {
    copy = detail.map((item) => replaceTexts(item, replacements));
  } else if (isPlainObject(detail)) {
    const copied: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, child] of Object.entries(detail)) {
      copied[key] = replaceTexts(child, replacements);
    }
    copy = { ...copied };
  }
  return copy;
}

/**
 * Classifier detail without the passwords in the request it came from.
 *
 * The email scanner records a whole field, and its note quotes what follows the first `@`.
 */
export function withoutPasswordText(detail: unknown, request: unknown): unknown {
  const texts = new Set<string>();
  collectPasswordTexts(request, texts);
  texts.delete('');

  const replacements = new Map<string, string>();
  for (const text of texts) {
    replacements.set(text, PASSWORD_TEXT_MARKER);
    const afterAt = text.slice(text.indexOf('@') + 1);
    replacements.set(taintedDomainNote(afterAt), taintedDomainNote(PASSWORD_TEXT_MARKER));
  }
  return replacements.size > 0 ? replaceTexts(detail, replacements) : detail;
}

/** The note for each removed key. */
export function passwordKeyNote(path: string): string {
  return `Not stored: ${path}, a key containing "pass"`;
}
