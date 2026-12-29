/**
 * reputation/headwall-provider.ts — trusts the operator's own hosts, listed by an HTTP endpoint.
 *
 * Used only when `SS3_HEADWALL_API_URL` and `SS3_HEADWALL_API_KEY` are set. Without them the server logs
 * a warning.
 */

import ipaddr from 'ipaddr.js';

/** ss2's timeout for the host fetch. */
const FETCH_TIMEOUT_MS = 15_000;

interface HeadwallHost {
  is_public_facing?: boolean;
  public_addresses?: unknown[];
}

export interface HeadwallProvider {
  name: string;
  testAddresses: string[];
  ipv4: { addresses: string[]; ranges: string[] };
  ipv6: { addresses: string[]; ranges: string[] };
  reload(): Promise<void>;
}

export interface HeadwallProviderOptions {
  apiUrl: string;
  apiKey: string;
  logger?: { warn: (message: string) => void; error: (message: string) => void };
}

export function createHeadwallProvider(options: HeadwallProviderOptions): HeadwallProvider {
  const { apiUrl, apiKey } = options;
  const logger = options.logger ?? { warn: () => undefined, error: () => undefined };

  const provider: HeadwallProvider = {
    name: 'Headwall Hosting',
    // Read only by the package's own self-test, which isn't run here.
    testAddresses: [],
    ipv4: { addresses: [], ranges: [] },
    ipv6: { addresses: [], ranges: [] },

    async reload(): Promise<void> {
      if (!apiUrl) {
        throw new Error('Headwall Hosting: apiUrl not specified');
      }
      if (!apiKey) {
        throw new Error('Headwall Hosting: apiKey not specified');
      }

      // ⚠ The key goes in the query string, not the body. ss2's comment records
      // why: the previous superagent call sent it in a GET body, which native
      // fetch disallows outright.
      const url = `${apiUrl}/host?key=${encodeURIComponent(apiKey)}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

      let hosts: unknown;
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error(`Headwall Hosting: HTTP ${response.status}`);
        }

        hosts = await response.json();
      } finally {
        clearTimeout(timer);
      }

      // ⚠ **Only replace the list when the fetch actually returned hosts.** A
      // transient empty or garbled response must not wipe known-good data —
      // which would silently turn our own infrastructure untrusted until the
      // next successful reload. ss2 guards this deliberately and so does this.
      if (!Array.isArray(hosts) || hosts.length === 0) {
        logger.warn('Headwall Hosting: empty host list, keeping the previous addresses');
        return;
      }

      const ipv4Addresses: string[] = [];
      const ipv6Addresses: string[] = [];

      for (const host of hosts as HeadwallHost[]) {
        if (!host.is_public_facing || !Array.isArray(host.public_addresses)) {
          continue;
        }

        for (const candidate of host.public_addresses) {
          const address = String(candidate).trim();
          let kind: string;

          try {
            kind = ipaddr.parse(address).kind();
          } catch (error) {
            logger.error(
              `Headwall Hosting: failed to parse IP: ${address}: ${(error as Error).message}`,
            );
            continue;
          }

          if (kind === 'ipv4') {
            ipv4Addresses.push(address);
          } else if (kind === 'ipv6') {
            ipv6Addresses.push(address);
          }
        }
      }

      if (ipv4Addresses.length === 0 && ipv6Addresses.length === 0) {
        logger.warn('Headwall Hosting: no usable address in the list, keeping the previous ones');
        return;
      }

      // ⚠ Only the IPv4 list is replaced, so the IPv6 one grows on each reload. Duplicates don't change an
      // answer: `docs/parity.md` (*Reputation*).
      provider.ipv4.addresses.splice(0, provider.ipv4.addresses.length, ...ipv4Addresses);
      provider.ipv6.addresses.push(...ipv6Addresses);
    },
  };

  return provider;
}
