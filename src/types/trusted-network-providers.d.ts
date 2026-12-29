/**
 * Types for `@headwall/trusted-network-providers`, which has none. Only what is used is declared, so a
 * typo in a call is a compile error.
 */

declare module '@headwall/trusted-network-providers' {
  export interface TrustedProvider {
    name: string;
    /** The group this provider belongs to, e.g. `"ai-crawler"`; absent if uncategorised. */
    category?: string;
    /** Its IPv4 addresses and CIDR ranges. */
    ipv4?: { addresses: string[]; ranges: string[] };
    ipv6?: { addresses: string[]; ranges: string[] };
    /** Fetch the current networks, for a provider that publishes them. */
    reload?(): unknown;
  }

  interface LoadDefaultProvidersOptions {
    /** Categories to leave unregistered, e.g. `['ai-crawler']`. */
    excludeCategories?: string[];
  }

  interface TrustedNetworkProviders {
    /** The provider's name (e.g. `"Googlebot"`), or `null` if not recognised. */
    getTrustedProvider(ipAddress: string): string | null;
    /**
     * Register the built-in providers. ⚠ Until this is called the list is
     * **empty** and every address is untrusted — see the header of
     * `src/reputation/trusted-providers.ts` for what that cost.
     */
    loadDefaultProviders(options?: LoadDefaultProvidersOptions): void;
    /** Register a custom provider. */
    addProvider(provider: unknown): void;
    /** Remove a provider by name, and forget every cached answer. */
    deleteProvider(providerName: string): void;
    /** Re-fetch the providers that publish their ranges dynamically. */
    reloadAll(): Promise<unknown>;
    /** Registered providers in the given category, in registration order. */
    getProvidersByCategory(category: string): TrustedProvider[];
    /**
     * Remove every provider in a category and return their names.
     *
     * ⚠ Added in 2.4.0, and undefined before that.
     */
    deleteProvidersByCategory(category: string): string[];
    /** The registered providers. Length 0 means `loadDefaultProviders` never ran. */
    providers?: TrustedProvider[];
  }

  const trustedNetworkProviders: TrustedNetworkProviders;
  export default trustedNetworkProviders;

  /** The AI-crawler category: Applebot, ChatGPT-User, GPTBot, OAI-SearchBot. */
  export const PROVIDER_CATEGORY_AI_CRAWLER: string;
}
