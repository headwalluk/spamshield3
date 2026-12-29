/**
 * `ss3 sites import` planning: domains from the history, owners from allow-list groups.
 */

import { planSiteImport, type ImportSources } from '../src/sites/import-plan.js';

function sources(overrides: Partial<ImportSources> = {}): ImportSources {
  return {
    callers: [
      { caller: 'shop.example.co.uk', events: 300 },
      { caller: 'example.com', events: 40 },
      { caller: 'WWW.Example.com', events: 2 },
      { caller: 'web7', events: 1000 },
      { caller: '000-default', events: 500 },
    ],
    messageHosts: [
      { host: 'example.com', messages: 5 },
      { host: 'quiet.example.org', messages: 1 },
    ],
    groups: [
      { licenceId: 101, group: 'shop-example-co-uk' },
      { licenceId: 101, group: 'office-email' },
    ],
    existingDomains: new Set<string>(),
    defaultAccountId: 101,
    ...overrides,
  };
}

describe('planSiteImport', () => {
  it('merges callers and message hosts by normalised domain, busiest first', () => {
    const plan = planSiteImport(sources());
    expect(plan.proposals.map((proposal) => proposal.domain)).toEqual([
      'shop.example.co.uk',
      'example.com',
      'quiet.example.org',
    ]);
    expect(plan.proposals[1]).toMatchObject({ domain: 'example.com', events: 42, messages: 5 });
  });

  it('rejects server names, busiest first', () => {
    expect(planSiteImport(sources()).rejected).toEqual([
      { value: 'web7', count: 1000 },
      { value: '000-default', count: 500 },
    ]);
  });

  it('takes the owner from a matching allow-list group, else the named account', () => {
    const plan = planSiteImport(sources({ defaultAccountId: 9 }));
    expect(plan.proposals[0]).toMatchObject({
      domain: 'shop.example.co.uk',
      group: 'shop-example-co-uk',
      accountId: 101,
      ownerSource: 'allow-list',
    });
    expect(plan.proposals[1]).toMatchObject({ accountId: 9, ownerSource: 'default' });
  });

  it('leaves the owner open when no account was named', () => {
    const plan = planSiteImport(sources({ defaultAccountId: null }));
    expect(plan.proposals[1]).toMatchObject({ accountId: null, ownerSource: 'none' });
    expect(plan.proposals[0]?.ownerSource).toBe('allow-list');
  });

  it('ignores a group shared by several licences when choosing the owner', () => {
    const plan = planSiteImport(
      sources({
        defaultAccountId: 9,
        groups: [
          { licenceId: 101, group: 'shop-example-co-uk' },
          { licenceId: 102, group: 'shop-example-co-uk' },
        ],
      }),
    );
    expect(plan.proposals[0]).toMatchObject({ accountId: 9, ownerSource: 'default' });
  });

  it('skips a null message host (nullable on ss2-shaped databases)', () => {
    const plan = planSiteImport(sources({ messageHosts: [{ host: null, messages: 9 }] }));
    expect(plan.proposals.map((proposal) => proposal.domain)).toEqual([
      'shop.example.co.uk',
      'example.com',
    ]);
  });

  it('skips domains that are already sites', () => {
    const plan = planSiteImport(sources({ existingDomains: new Set(['example.com']) }));
    expect(plan.alreadySites).toEqual(['example.com']);
    expect(plan.proposals.map((proposal) => proposal.domain)).not.toContain('example.com');
  });

  it('lists allow-list groups that match no domain', () => {
    expect(planSiteImport(sources()).unmatchedGroups).toEqual([
      { licenceId: 101, group: 'office-email' },
    ]);
  });
});
