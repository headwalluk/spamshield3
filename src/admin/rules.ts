/**
 * admin/rules.ts — add and re-score rules in `bad_web_hosts` and `bad_phrases`.
 *
 * Writes go straight to the tables. Each API worker picks them up on its next
 * reload of that lookup (`RELOAD_MINUTES`), not immediately — see
 * `docs/rule-lookups.md` §2.
 */

import type { Knex } from 'knex';
import type { BadWebHostsStore } from '../lookups/bad-web-hosts.js';
import { tokenise } from '../scoring/tokeniser.js';

export const DEFAULT_WEB_HOST_SCORE = 4;
export const DEFAULT_PHRASE_SCORE = 0.5;
export const DEFAULT_PHRASE_LANGUAGE = 'en';

/** `bad_web_hosts.fqdn` is varchar(128); `bad_phrases.phrase` is varchar(100). */
const FQDN_MAX_LENGTH = 128;
const PHRASE_MAX_LENGTH = 100;

const FQDN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

/** Parse a rule score from the command line, rejecting anything not finite. */
export function parseScore(text: string): number {
  const score = Number(text.trim());
  if (text.trim() === '' || !Number.isFinite(score)) {
    throw new Error(`Score must be a number, got "${text}"`);
  }
  return score;
}

/**
 * Reduce a URL, email address or hostname to the bare fqdn `bad_web_hosts` stores.
 *
 * ⚠ A leading dot is rejected rather than stripped: the lookup always prepends
 * one to partial rules, so `.example.com` could never match (docs/rule-lookups.md
 * §9). Partial matching is the `can_be_partial` flag, not the spelling.
 */
export function normaliseFqdn(input: string): string {
  let host = input.trim().toLowerCase();

  if (host.startsWith('.') || host.startsWith('*.')) {
    throw new Error(
      `"${input}": store the bare domain and use the partial-match option to cover subdomains`,
    );
  }

  host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  host = host.slice(host.lastIndexOf('@') + 1);
  host = host
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');

  if (host.length > FQDN_MAX_LENGTH || !FQDN_PATTERN.test(host)) {
    throw new Error(`"${input}" is not a hostname`);
  }

  return host;
}

export interface BadWebHostRow {
  id: number;
  fqdn: string;
  score: number;
  added_when: Date;
  is_permanent: number;
  can_be_partial: number | null;
}

/** How the lookup would score a host: its own rule, or the partial rule covering it. */
export interface WebHostMatch {
  rule: string;
  score: number;
  isPartial: boolean;
}

/**
 * The rule that `scoreWebHost` would apply to `fqdn`, or null.
 *
 * Mirrors `scoreWebHost` in `lookups/bad-web-hosts.ts`: exact first, then the
 * first partial suffix with a positive score.
 */
export function explainWebHost(store: BadWebHostsStore, fqdn: string): WebHostMatch | null {
  let match: WebHostMatch | null = null;

  const exactScore = store.hosts[fqdn];
  if (exactScore !== undefined) {
    match = { rule: fqdn, score: exactScore, isPartial: false };
  } else {
    for (const partial of store.partials) {
      const suffix = `.${partial}`;
      const partialScore = store.hosts[partial] ?? 0;
      if (fqdn.length > suffix.length && fqdn.endsWith(suffix) && partialScore > 0) {
        match = { rule: partial, score: partialScore, isPartial: true };
        break;
      }
    }
  }

  return match;
}

export async function findBadWebHost(db: Knex, fqdn: string): Promise<BadWebHostRow | undefined> {
  return (await db('bad_web_hosts').where({ fqdn }).first()) as BadWebHostRow | undefined;
}

export interface NewBadWebHost {
  fqdn: string;
  score: number;
  canBePartial: boolean;
  isPermanent: boolean;
}

/** Insert a `bad_web_hosts` row; an existing rule for the fqdn is an error. */
export async function addBadWebHost(db: Knex, host: NewBadWebHost): Promise<void> {
  const existing = await findBadWebHost(db, host.fqdn);
  if (existing) {
    throw new Error(`${host.fqdn} is already listed with score ${existing.score}`);
  }

  await db('bad_web_hosts').insert({
    fqdn: host.fqdn,
    score: host.score,
    can_be_partial: host.canBePartial ? 1 : 0,
    is_permanent: host.isPermanent ? 1 : 0,
  });
}

/** Change an existing host's score. */
export async function setBadWebHostScore(db: Knex, fqdn: string, score: number): Promise<number> {
  const existing = await findBadWebHost(db, fqdn);
  if (!existing) {
    throw new Error(`${fqdn} is not in bad_web_hosts`);
  }

  await db('bad_web_hosts').where({ id: existing.id }).update({ score });
  return existing.score;
}

/** Delete a host's rule. */
export async function removeBadWebHost(db: Knex, fqdn: string): Promise<void> {
  const deleted = await db('bad_web_hosts').where({ fqdn }).delete();
  if (deleted === 0) {
    throw new Error(`${fqdn} is not in bad_web_hosts`);
  }
}

/** A phrase as the lookup will hold it: tokenised, salutations untouched. */
export function canonicalPhrase(text: string): string {
  return tokenise(text, { skipSalutations: true }).sanitised;
}

/** Whether a canonical phrase would match a stored (tokenised) message body. */
export function bodyContainsPhrase(body: string, canonical: string): boolean {
  return canonical !== '' && ` ${body} `.includes(` ${canonical} `);
}

export interface BadPhraseRow {
  id: number;
  language: string;
  phrase: string;
  score: number;
}

/**
 * Every row in `language` that canonicalises to the same phrase as `text`.
 *
 * The lookup de-duplicates on the canonical form, so these are all one rule.
 */
export async function findBadPhrases(
  db: Knex,
  text: string,
  language: string,
): Promise<BadPhraseRow[]> {
  const canonical = canonicalPhrase(text);
  const rows = (await db('bad_phrases')
    .select('id', 'language', 'phrase', 'score')
    .where({ language })
    .orderBy('id')) as BadPhraseRow[];

  return rows.filter((row) => canonical !== '' && canonicalPhrase(row.phrase) === canonical);
}

export interface NewBadPhrase {
  phrase: string;
  score: number;
  language: string;
}

/** Insert a phrase; one that already exists in canonical form is an error. */
export async function addBadPhrase(db: Knex, newPhrase: NewBadPhrase): Promise<void> {
  const phrase = newPhrase.phrase.trim();

  if (canonicalPhrase(phrase) === '') {
    throw new Error(`"${newPhrase.phrase}" has no words left after tokenising`);
  }
  if (phrase.length > PHRASE_MAX_LENGTH) {
    throw new Error(`Phrases are limited to ${PHRASE_MAX_LENGTH} characters`);
  }

  const existing = await findBadPhrases(db, phrase, newPhrase.language);
  if (existing.length > 0) {
    throw new Error(`Already listed as "${existing[0]!.phrase}" with score ${existing[0]!.score}`);
  }

  await db('bad_phrases').insert({
    language: newPhrase.language,
    phrase,
    score: newPhrase.score,
  });
}

/**
 * Re-score every row matching the phrase's canonical form.
 *
 * All of them, because the lookup keeps whichever row MariaDB returns first.
 */
export async function setBadPhraseScore(
  db: Knex,
  text: string,
  language: string,
  score: number,
): Promise<BadPhraseRow[]> {
  const existing = await findBadPhrases(db, text, language);
  if (existing.length === 0) {
    throw new Error(`No ${language} phrase matches "${text}"`);
  }

  await db('bad_phrases')
    .whereIn(
      'id',
      existing.map((row) => row.id),
    )
    .update({ score });
  return existing;
}
