/**
 * reputation/configured-providers.ts — the trusted networks chosen by the settings.
 *
 * Shared by the API and `ss3 blocklist create`, so both trust the same networks.
 */

import type { Config } from '../config.js';
import { createHeadwallProvider } from './headwall-provider.js';
import {
  createTrustedProviderRegistry,
  PROVIDER_CATEGORY_AI_CRAWLER,
  type TrustedProviderRegistry,
} from './trusted-providers.js';

export interface ProviderLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

/** Build (but do not load) the registry the configuration describes. */
export function createConfiguredTrustedProviders(
  config: Pick<Config, 'headwallApi' | 'trustedProviders'>,
  logger: ProviderLogger,
): TrustedProviderRegistry {
  // ss2 registers this in `config.loadLocalConfig()`. Credential-gated, so it is
  // skipped — loudly — when unconfigured rather than failing at reload.
  const headwallProviders = [];
  if (config.headwallApi.url && config.headwallApi.key) {
    headwallProviders.push(
      createHeadwallProvider({
        apiUrl: config.headwallApi.url,
        apiKey: config.headwallApi.key,
        logger,
      }),
    );
  } else {
    logger.warn(
      'SS3_HEADWALL_API_URL/SS3_HEADWALL_API_KEY not set — Headwall’s own hosts will be ' +
        'treated as ordinary addresses. ss2 configures this in production.',
    );
  }

  return createTrustedProviderRegistry({
    extraProviders: headwallProviders,
    excludeCategories: config.trustedProviders.excludeAiCrawlers
      ? [PROVIDER_CATEGORY_AI_CRAWLER]
      : [],
    logger,
  });
}
