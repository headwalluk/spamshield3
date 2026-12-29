/**
 * reputation/trusted-providers.ts — loads the list of trusted networks.
 *
 * ⚠ An empty list looks like an ordinary "not trusted" answer for every address, and can cost a crawler
 * 50 points. So every way of ending up with one is an error at start-up.
 */

import trustedProviders, {
  PROVIDER_CATEGORY_AI_CRAWLER,
  type TrustedProvider,
} from '@headwall/trusted-network-providers';
import type { ProviderNetwork } from '../networks/import.js';
import type { TrustedProviderLookup } from './types.js';

/**
 * The AI-crawler category — Applebot, ChatGPT-User, GPTBot, OAI-SearchBot.
 * Re-exported so callers name the category through this module rather than
 * reaching into the package, and so the four names live in exactly one place:
 * upstream, where the fifth will be added.
 */
export { PROVIDER_CATEGORY_AI_CRAWLER };

/**
 * ss2's reload cadence — `config.housekeeping.reloadTrustedNetworkProvidersInterval`,
 * 86,400,000 ms. The published ranges change on a scale of days, so daily is
 * ample; the value is kept in milliseconds to match ss2 rather than restated as
 * a cron expression.
 */
export const RELOAD_INTERVAL_MS = 86_400_000;

/** How often to try again while an extra provider has no networks. */
export const EMPTY_RETRY_INTERVAL_MS = 60_000;

export interface LoadOptions {
  /**
   * Fetch the dynamically-published ranges as well as the built-in static ones.
   * Defaults to true; a test passes false to stay offline, since the static
   * ranges alone are enough to prove the list is populated.
   */
  refresh?: boolean;
}

export interface TrustedProviderRegistry extends TrustedProviderLookup {
  /** Load the built-in providers and (by default) fetch their current ranges. */
  load(options?: LoadOptions): Promise<void>;
  /** Begin the periodic refresh. Call after `load()`. */
  start(): void;
  /** Stop the periodic refresh. Idempotent. */
  stop(): void;
  /** How many providers are registered — 0 means the list never loaded. */
  size(): number;
  /** The registered providers' names, in registration order. */
  providerNames(): string[];
  /** The extra providers with no networks loaded, whose addresses would be treated as ordinary ones. */
  emptyExtraProviders(): string[];
  /** Every IPv4 address and range the registered providers hold. */
  ipv4Networks(): ProviderNetwork[];
}

export interface TrustedProviderOptions {
  /** Extra providers to trust alongside the built-in list. */
  extraProviders?: ReadonlyArray<{ name: string; reload(): Promise<void> }>;
  /**
   * Categories to stop trusting, such as `['ai-crawler']`. They are loaded and then removed, so that the
   * names can be logged. Nothing is served before that.
   */
  excludeCategories?: string[];
  logger?: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
}

const SILENT = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Stop trusting whole categories, and log which networks went.
 *
 * ⚠ Both failures are fatal: if nothing was removed, lookups would go on answering as if all was well.
 */
function excludeCategory(
  logger: { info: (message: string) => void; warn: (message: string) => void },
  categories: string[],
): void {
  if (categories.length === 0) {
    return;
  }

  // On < 2.4.0 this function is absent and `loadDefaultProviders` ignores an
  // options argument entirely, so the exclusion would be a no-op with nothing
  // to show for it. The version range in package.json says this cannot happen;
  // the empty provider list was also impossible, right up until it shipped.
  if (typeof trustedProviders.deleteProvidersByCategory !== 'function') {
    throw new Error(
      'The installed @headwall/trusted-network-providers has no category support, so ' +
        `it cannot exclude ${categories.join(', ')}. Version 2.4.0 or later is required.`,
    );
  }

  for (const category of categories) {
    const removedNames = trustedProviders.deleteProvidersByCategory(category);

    if (removedNames.length === 0) {
      throw new Error(
        `Trusted-network provider category "${category}" matched no providers, so nothing ` +
          'was excluded. Either the category name or the upstream provider list has changed.',
      );
    }

    // At warn, not info: this changes which networks are trusted, and it should
    // be visible in a log that is actually read.
    logger.warn(
      `Excluded ${removedNames.length} provider(s) in category "${category}" from trusted ` +
        `networks: ${removedNames.join(', ')}`,
    );
  }
}

/** Whether a provider holds any address or range. */
function hasNetworks(provider: TrustedProvider): boolean {
  return [provider.ipv4, provider.ipv6].some(
    (pool) => (pool?.addresses.length ?? 0) > 0 || (pool?.ranges.length ?? 0) > 0,
  );
}

export function createTrustedProviderRegistry({
  logger = SILENT,
  extraProviders = [],
  excludeCategories = [],
}: TrustedProviderOptions = {}): TrustedProviderRegistry {
  let timer: NodeJS.Timeout | undefined;
  let emptyRetryTimer: NodeJS.Timeout | undefined;

  /** The empty extra providers, as registered. An earlier registry in this process may have added them. */
  const emptyRegisteredExtras = (): TrustedProvider[] =>
    (trustedProviders.providers ?? []).filter(
      (provider) =>
        extraProviders.some((extra) => extra.name === provider.name) && !hasNetworks(provider),
    );

  /** Fetch each empty extra provider again. */
  const retryEmptyExtras = async (): Promise<void> => {
    for (const provider of emptyRegisteredExtras()) {
      try {
        await provider.reload?.();
      } catch (error) {
        logger.error(`${provider.name}: retry failed: ${(error as Error).message}`);
      }
      if (hasNetworks(provider)) {
        // Registering it again clears the package's cache of "not trusted" answers.
        trustedProviders.deleteProvider(provider.name);
        trustedProviders.addProvider(provider);
        logger.info(`${provider.name}: loaded after a retry`);
      }
    }
  };

  return {
    async load({ refresh = true }: LoadOptions = {}): Promise<void> {
      // ss2 does this at `app.js:9`, before anything else.
      trustedProviders.loadDefaultProviders();

      if ((trustedProviders.providers?.length ?? 0) === 0) {
        // A silent empty list is the failure this module was written to prevent,
        // so it is loud rather than logged-and-forgotten.
        throw new Error(
          'Trusted-network providers failed to load: the list is empty, so every ' +
            'trusted crawler would be scored as an ordinary address',
        );
      }

      excludeCategory(logger, excludeCategories);

      for (const provider of extraProviders) {
        trustedProviders.addProvider(provider);
      }

      const count = trustedProviders.providers?.length ?? 0;
      logger.info(
        `Loaded ${count - extraProviders.length} trusted-network providers` +
          (extraProviders.length > 0 ? ` plus ${extraProviders.length} custom` : ''),
      );

      // Fetch the ranges that some providers publish, before the port opens. A failure isn't fatal: the ranges
      // shipped with the package are already loaded.
      if (!refresh) {
        return;
      }

      try {
        await trustedProviders.reloadAll();
      } catch (error) {
        logger.error(`Initial trusted-provider reload failed: ${(error as Error).message}`);
      }

      for (const provider of emptyRegisteredExtras()) {
        logger.error(
          `${provider.name}: no networks loaded, so its addresses are treated as ordinary ones`,
        );
      }
    },

    start(): void {
      if (timer) {
        return;
      }
      timer = setInterval(() => {
        void trustedProviders.reloadAll().catch((error: unknown) => {
          logger.error(`Trusted-provider reload failed: ${(error as Error).message}`);
        });
      }, RELOAD_INTERVAL_MS);
      // Never hold the process open for a background refresh.
      timer.unref?.();
      emptyRetryTimer = setInterval(() => {
        void retryEmptyExtras();
      }, EMPTY_RETRY_INTERVAL_MS);
      emptyRetryTimer.unref?.();
    },

    stop(): void {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      if (emptyRetryTimer) {
        clearInterval(emptyRetryTimer);
        emptyRetryTimer = undefined;
      }
    },

    getTrustedProvider(ipAddress: string): string | null {
      return trustedProviders.getTrustedProvider(ipAddress);
    },

    size(): number {
      return trustedProviders.providers?.length ?? 0;
    },

    providerNames(): string[] {
      return (trustedProviders.providers ?? []).map((provider) => provider.name);
    },

    emptyExtraProviders(): string[] {
      return emptyRegisteredExtras().map((provider) => provider.name);
    },

    ipv4Networks(): ProviderNetwork[] {
      return (trustedProviders.providers ?? []).flatMap((provider) =>
        [...(provider.ipv4?.addresses ?? []), ...(provider.ipv4?.ranges ?? [])].map((network) => ({
          providerName: provider.name,
          network,
        })),
      );
    },
  };
}
