/**
 * auth/networks.ts — the networks a key may be used from (`api_key_allowed_networks`).
 *
 * See `docs/accounts-sites-and-keys.md` (*Allowed networks*). A key with no networks works from
 * anywhere.
 */

import ipaddr from 'ipaddr.js';

/** The most networks one key may hold. */
export const MAX_NETWORKS_PER_KEY = 20;

/** Whether a string is a dotted-quad IPv4 address or an IPv6 address. */
function isStrictAddress(value: string): boolean {
  return value.includes(':')
    ? ipaddr.IPv6.isValid(value)
    : ipaddr.IPv4.isValidFourPartDecimal(value);
}

/** Parse an address, folding IPv4-mapped IPv6 (`::ffff:192.0.2.1`) to IPv4; null when invalid. */
export function parseAddress(value: string): ipaddr.IPv4 | ipaddr.IPv6 | null {
  const trimmed = value.trim();
  return isStrictAddress(trimmed) ? ipaddr.process(trimmed) : null;
}

/** An address or CIDR as a canonical CIDR (`203.0.113.0/24`, `2001:db8::/32`); null when invalid. */
export function normaliseNetwork(value: string): string | null {
  const trimmed = value.trim();
  const [addressPart = '', prefixPart, extraPart] = trimmed.split('/');
  const address = extraPart === undefined ? parseAddress(addressPart) : null;
  let network: string | null = null;

  if (address && prefixPart === undefined) {
    network = `${address.toString()}/${address.kind() === 'ipv4' ? 32 : 128}`;
  } else if (address && /^\d{1,3}$/.test(prefixPart ?? '')) {
    const prefixLength = Number.parseInt(prefixPart ?? '', 10);
    const cidr = `${address.toString()}/${prefixLength}`;
    if (address.kind() === 'ipv4' && prefixLength <= 32) {
      network = `${ipaddr.IPv4.networkAddressFromCIDR(cidr).toString()}/${prefixLength}`;
    } else if (address.kind() === 'ipv6' && prefixLength <= 128) {
      network = `${ipaddr.IPv6.networkAddressFromCIDR(cidr).toString()}/${prefixLength}`;
    }
  }

  return network;
}

/** Normalise a list of networks, de-duplicated; `invalid` lists the entries that aren't networks. */
export function normaliseNetworkList(values: readonly string[]): {
  networks: string[];
  invalid: string[];
} {
  const networks = new Set<string>();
  const invalid: string[] = [];
  for (const value of values) {
    const network = normaliseNetwork(value);
    if (network === null) {
      invalid.push(value);
    } else {
      networks.add(network);
    }
  }
  return { networks: [...networks], invalid };
}

/** Whether `address` is a public unicast address: not private, loopback, link-local or reserved. */
export function isPublicAddress(address: string): boolean {
  return parseAddress(address)?.range() === 'unicast';
}

/** Whether `address` falls in any of `networks`. An empty list allows every address. */
export function isAddressAllowed(address: string, networks: readonly string[]): boolean {
  let isAllowed = networks.length === 0;

  if (!isAllowed) {
    const parsed = parseAddress(address);
    for (const network of networks) {
      // A malformed row (inserted by hand) allows nothing, rather than throwing mid-auth.
      if (!ipaddr.isValidCIDR(network)) {
        continue;
      }
      const [networkAddress, prefixLength] = ipaddr.parseCIDR(network);
      if (
        parsed &&
        parsed.kind() === networkAddress.kind() &&
        parsed.match(networkAddress, prefixLength)
      ) {
        isAllowed = true;
        break;
      }
    }
  }

  return isAllowed;
}

/** The `GROUP_CONCAT` of a key's networks, as the licence query returns it, split into a list. */
export function networksFromColumn(value: string | null | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}
