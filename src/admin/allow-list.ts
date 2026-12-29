/**
 * admin/allow-list.ts — inspect and prune `ip_always_allow` from the CLI.
 *
 * A removal takes effect on the next request, and in the exported blocklist when it is next written.
 */

import ipaddr from 'ipaddr.js';
import type { Knex } from 'knex';

export interface AllowListRow {
  licence_id: number;
  licence_title: string | null;
  address: string;
  group: string;
  added_when: Date;
  expires_when: Date | null;
  country: string | null;
}

export interface AllowListGroupRow {
  licence_id: number;
  group: string;
  total: number;
}

/**
 * The spellings an address may be stored under: as typed, and ipaddr's canonical form.
 *
 * ⚠ IPv6 rows are stored compact (`2001:db8::1`); a pasted expanded form would
 * otherwise miss them. Case is covered by the column's `_ci` collation.
 */
export function addressCandidates(input: string): string[] {
  const address = input.trim();
  // ⚠ Not `ipaddr.isValid`, which accepts legacy short forms such as `1.2.3`.
  if (!ipaddr.IPv4.isValidFourPartDecimal(address) && !ipaddr.IPv6.isValid(address)) {
    throw new Error(`"${input}" is not an IP address`);
  }
  return [...new Set([address, ipaddr.parse(address).toString()])];
}

/** Parse a `--licence` option into a licence id, or `undefined` when absent. */
export function parseLicenceId(text: string | undefined): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  const licenceId = Number(text.trim());
  if (!Number.isInteger(licenceId) || licenceId <= 0) {
    throw new Error(`--licence must be a licence id, got "${text}"`);
  }
  return licenceId;
}

/** Refuse an unscoped delete whose matches span more than one licence. */
export function assertSingleLicence(licenceIds: number[], what: string): void {
  const distinct = [...new Set(licenceIds)].sort((left, right) => left - right);
  if (distinct.length > 1) {
    throw new Error(
      `${what} is on ${distinct.length} licences (${distinct.join(', ')}). ` +
        'Choose one with --licence <id>.',
    );
  }
}

/** Every allow-list entry for an address, across licences unless one is given. */
export async function findAllowListEntries(
  db: Knex,
  addressInput: string,
  licenceId?: number,
): Promise<AllowListRow[]> {
  const query = db('ip_always_allow')
    .leftJoin('licences', 'licences.id', 'ip_always_allow.licence_id')
    .whereIn('ip_always_allow.address', addressCandidates(addressInput))
    .select(
      'ip_always_allow.licence_id',
      'licences.title as licence_title',
      'ip_always_allow.address',
      'ip_always_allow.group',
      'ip_always_allow.added_when',
      'ip_always_allow.expires_when',
      'ip_always_allow.country',
    )
    .orderBy('ip_always_allow.licence_id');

  if (licenceId !== undefined) {
    void query.where('ip_always_allow.licence_id', licenceId);
  }

  return (await query) as AllowListRow[];
}

/** Distinct groups and their address counts, per licence. */
export async function listAllowListGroups(
  db: Knex,
  licenceId?: number,
): Promise<AllowListGroupRow[]> {
  const query = db('ip_always_allow')
    .select('licence_id', 'group')
    .count({ total: '*' })
    .groupBy('licence_id', 'group')
    .orderBy([{ column: 'licence_id' }, { column: 'group' }]);

  if (licenceId !== undefined) {
    void query.where({ licence_id: licenceId });
  }

  const rows = (await query) as { licence_id: number; group: string; total: number | string }[];
  return rows.map((row) => ({ ...row, total: Number(row.total) }));
}

/** Remove an address from the allow-list; returns the number of rows deleted. */
export async function removeAllowListAddress(
  db: Knex,
  addressInput: string,
  licenceId?: number,
): Promise<number> {
  const entries = await findAllowListEntries(db, addressInput, licenceId);
  if (entries.length === 0) {
    throw new Error(`${addressInput.trim()} is not on the allow-list`);
  }
  assertSingleLicence(
    entries.map((entry) => entry.licence_id),
    addressInput.trim(),
  );

  return db('ip_always_allow')
    .where({ licence_id: entries[0]!.licence_id })
    .whereIn(
      'address',
      entries.map((entry) => entry.address),
    )
    .delete();
}

/**
 * Remove every address in a group; returns the number of rows deleted.
 *
 * ⚠ Matched on the stored name, not `sanitiseGroupName`: legacy rows such as
 * `Blundell Harling Email` predate sanitising and would never match it.
 */
export async function removeAllowListGroup(
  db: Knex,
  groupInput: string,
  licenceId?: number,
): Promise<number> {
  const group = groupInput.trim();
  if (group === '') {
    throw new Error('Group name must not be empty');
  }

  const matches = (await listAllowListGroups(db, licenceId)).filter(
    (row) => row.group.toLowerCase() === group.toLowerCase(),
  );
  if (matches.length === 0) {
    throw new Error(`No allow-list group named "${group}"`);
  }
  assertSingleLicence(
    matches.map((row) => row.licence_id),
    `Group "${group}"`,
  );

  return db('ip_always_allow').where({ licence_id: matches[0]!.licence_id, group }).delete();
}
