/**
 * Trusted networks. An empty list looks like an ordinary answer, so these check that it is filled.
 * Offline: `refresh: false` uses the ranges shipped with the package.
 */

import {
  createTrustedProviderRegistry,
  PROVIDER_CATEGORY_AI_CRAWLER,
} from '../src/reputation/trusted-providers.js';

describe('trusted-network providers', () => {
  it('loads the built-in provider list', async () => {
    const registry = createTrustedProviderRegistry();
    await registry.load({ refresh: false });

    // 22 at the time of writing. Asserted as "more than a handful" rather than
    // an exact count, which would fail every time the upstream list grows.
    expect(registry.size()).toBeGreaterThan(10);
  });

  it('recognises a Cloudflare address — the exact regression', async () => {
    // 108.162.246.222 is one of the 94 addresses in the live harvest that ss2
    // called Cloudflare and ss3, with an empty list, called nothing.
    const registry = createTrustedProviderRegistry();
    await registry.load({ refresh: false });

    expect(registry.getTrustedProvider('108.162.246.222')).toBe('Cloudflare');
  });

  it('returns null for an ordinary address', async () => {
    const registry = createTrustedProviderRegistry();
    await registry.load({ refresh: false });

    // TEST-NET-3, never routable, so it cannot drift into someone's range.
    expect(registry.getTrustedProvider('203.0.113.7')).toBeNull();
  });

  it('reports a populated list, so an empty one is detectable', async () => {
    // ⚠ The failure mode this guards: an unpopulated list does not throw and
    // does not log — every lookup simply answers `null`, which is a completely
    // ordinary answer. `size()` is what makes the difference observable, and
    // `load()` throws rather than returning quietly if the list stays empty.
    const registry = createTrustedProviderRegistry();
    expect(registry.size()).toBeGreaterThanOrEqual(0);

    await registry.load({ refresh: false });
    expect(registry.size()).toBeGreaterThan(0);
  });

  it('stops cleanly without having started', () => {
    const registry = createTrustedProviderRegistry();
    expect(() => registry.stop()).not.toThrow();
  });
});

/**
 * Excluding AI crawlers. If it did nothing, no answer would show it, so `load()` throws when a category
 * matches nothing or the package is too old to know about them.
 */
describe('excluding the AI-crawler category', () => {
  it('removes exactly the four crawlers', async () => {
    const baseline = createTrustedProviderRegistry();
    await baseline.load({ refresh: false });
    const fullSize = baseline.size();

    const registry = createTrustedProviderRegistry({
      excludeCategories: [PROVIDER_CATEGORY_AI_CRAWLER],
    });
    await registry.load({ refresh: false });

    expect(registry.size()).toBe(fullSize - 4);
  });

  it('leaves every other provider trusted', async () => {
    const registry = createTrustedProviderRegistry({
      excludeCategories: [PROVIDER_CATEGORY_AI_CRAWLER],
    });
    await registry.load({ refresh: false });

    // The Cloudflare address from the differential — untouched by the switch.
    expect(registry.getTrustedProvider('108.162.246.222')).toBe('Cloudflare');
  });

  it('names what it excluded, so the change is never silent', async () => {
    const warnings: string[] = [];
    const registry = createTrustedProviderRegistry({
      excludeCategories: [PROVIDER_CATEGORY_AI_CRAWLER],
      logger: {
        info: () => undefined,
        warn: (message: string) => warnings.push(message),
        error: () => undefined,
      },
    });
    await registry.load({ refresh: false });

    const exclusionLine = warnings.find((message) => message.includes('Excluded'));
    expect(exclusionLine).toBeDefined();
    for (const providerName of ['Applebot', 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User']) {
      expect(exclusionLine).toContain(providerName);
    }
  });

  it('changes nothing when the switch is off', async () => {
    const baseline = createTrustedProviderRegistry();
    await baseline.load({ refresh: false });
    const fullSize = baseline.size();

    const registry = createTrustedProviderRegistry({ excludeCategories: [] });
    await registry.load({ refresh: false });

    expect(registry.size()).toBe(fullSize);
  });

  it('throws when the category matches no providers', async () => {
    // A misspelled category, or an upstream list that has moved on. Excluding
    // nothing while believing otherwise is the failure worth being loud about.
    const registry = createTrustedProviderRegistry({ excludeCategories: ['no-such-category'] });

    await expect(registry.load({ refresh: false })).rejects.toThrow(/matched no providers/);
  });

  it('restores the crawlers on a subsequent load without the switch', async () => {
    // The upstream registry is a singleton, so a later boot in the same process
    // must not inherit an earlier exclusion.
    const excluded = createTrustedProviderRegistry({
      excludeCategories: [PROVIDER_CATEGORY_AI_CRAWLER],
    });
    await excluded.load({ refresh: false });
    const excludedSize = excluded.size();

    const restored = createTrustedProviderRegistry();
    await restored.load({ refresh: false });

    expect(restored.size()).toBe(excludedSize + 4);
  });
});
