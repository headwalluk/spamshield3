/**
 * sites/import-plan.ts — which sites `ss3 sites import` would create from the history.
 *
 * See `docs/accounts-sites-and-keys.md` (*Sites*). `ip_log` and `recent_messages` record the caller
 * but not the licence, so only an allow-list group says who owns a domain. Everything else goes to
 * the account the operator names (the fleet account).
 */

import { allowListGroupFor, siteDomainFrom } from './domains.js';

export interface ImportSources {
  /** Distinct `ip_log.caller` values in the window, with their event counts. */
  callers: ReadonlyArray<{ caller: string; events: number }>;
  /** Distinct `recent_messages.caller_host_name` values, with their message counts. */
  messageHosts: ReadonlyArray<{ host: string | null; messages: number }>;
  /** Allow-list groups and the licence each belongs to. */
  groups: ReadonlyArray<{ licenceId: number; group: string }>;
  /** Domains that are already sites. */
  existingDomains: ReadonlySet<string>;
  /** Where a domain with no allow-list owner goes; null when none was named. */
  defaultAccountId: number | null;
}

export interface ImportProposal {
  domain: string;
  events: number;
  messages: number;
  /** The allow-list group that matched the domain, if any. */
  group: string | null;
  accountId: number | null;
  ownerSource: 'allow-list' | 'default' | 'none';
}

export interface ImportPlan {
  proposals: ImportProposal[];
  alreadySites: string[];
  /** Caller values that aren't domains (server names, IP addresses), with their counts. */
  rejected: Array<{ value: string; count: number }>;
  /** Allow-list groups that match no domain seen in the history. */
  unmatchedGroups: Array<{ licenceId: number; group: string }>;
}

/** Plan an import: one proposal per new domain, busiest first. */
export function planSiteImport(sources: ImportSources): ImportPlan {
  const tallies = new Map<string, { events: number; messages: number }>();
  const rejectedCounts = new Map<string, number>();

  const tally = (value: string, events: number, messages: number): void => {
    const domain = siteDomainFrom(value);
    if (domain === null) {
      rejectedCounts.set(value, (rejectedCounts.get(value) ?? 0) + events + messages);
    } else {
      const current = tallies.get(domain) ?? { events: 0, messages: 0 };
      tallies.set(domain, {
        events: current.events + events,
        messages: current.messages + messages,
      });
    }
  };

  for (const { caller, events } of sources.callers) {
    tally(caller, events, 0);
  }
  for (const { host, messages } of sources.messageHosts) {
    if (host === null) {
      continue;
    }
    tally(host, 0, messages);
  }

  const licencesByGroup = new Map<string, Set<number>>();
  for (const { licenceId, group } of sources.groups) {
    const licences = licencesByGroup.get(group.toLowerCase()) ?? new Set<number>();
    licences.add(licenceId);
    licencesByGroup.set(group.toLowerCase(), licences);
  }

  const matchedGroups = new Set<string>();
  const proposals: ImportProposal[] = [];
  const alreadySites: string[] = [];

  for (const [domain, counts] of tallies) {
    const group = allowListGroupFor(domain);
    const groupLicences = licencesByGroup.get(group);
    if (groupLicences) {
      matchedGroups.add(group);
    }

    if (sources.existingDomains.has(domain)) {
      alreadySites.push(domain);
      continue;
    }

    // A group shared by several licences says nothing about ownership.
    const groupOwner = groupLicences?.size === 1 ? [...groupLicences][0] : undefined;
    let accountId: number | null = sources.defaultAccountId;
    let ownerSource: ImportProposal['ownerSource'] = accountId === null ? 'none' : 'default';
    if (groupOwner !== undefined) {
      accountId = groupOwner;
      ownerSource = 'allow-list';
    }

    proposals.push({
      domain,
      ...counts,
      group: groupLicences ? group : null,
      accountId,
      ownerSource,
    });
  }

  proposals.sort(
    (first, second) =>
      second.events + second.messages - (first.events + first.messages) ||
      first.domain.localeCompare(second.domain),
  );

  const unmatchedKeys = new Set<string>();
  const unmatchedGroups: ImportPlan['unmatchedGroups'] = [];
  for (const { licenceId, group } of sources.groups) {
    const key = `${licenceId}:${group.toLowerCase()}`;
    if (!matchedGroups.has(group.toLowerCase()) && !unmatchedKeys.has(key)) {
      unmatchedKeys.add(key);
      unmatchedGroups.push({ licenceId, group });
    }
  }

  return {
    proposals,
    alreadySites: alreadySites.sort(),
    rejected: [...rejectedCounts]
      .map(([value, count]) => ({ value, count }))
      .sort((first, second) => second.count - first.count),
    unmatchedGroups,
  };
}
