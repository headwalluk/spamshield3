/**
 * http/client-address.ts — the address a request came from, believing proxies only when trusted.
 *
 * See `docs/accounts-sites-and-keys.md` (*Allowed networks*). Used for per-key allowed networks
 * only; legacy's `clientHostName` fallback keeps reading `X-Forwarded-For` as ss2 did.
 */

import type { FastifyRequest } from 'fastify';
import { isAddressAllowed, parseAddress } from '../auth/networks.js';

/** Resolves a request's client address. */
export type ClientAddressResolver = (request: FastifyRequest) => string;

/** How to find the client address: which peers are proxies, and the header they set. */
export interface ClientAddressOptions {
  /** Canonical CIDRs whose header is believed. Empty trusts no one. */
  trustedProxies: readonly string[];
  /** Lower-case header name, e.g. `cf-connecting-ip` or `x-forwarded-for`. */
  header: string;
}

/** An address in canonical form (IPv4-mapped IPv6 folded to IPv4), or the input unchanged. */
function canonicalAddress(value: string): string {
  return parseAddress(value)?.toString() ?? value;
}

/** Whether an address is one of the trusted proxies. */
function isTrustedProxy(address: string, trustedProxies: readonly string[]): boolean {
  return trustedProxies.length > 0 && isAddressAllowed(address, trustedProxies);
}

/**
 * The client address from a peer and a forwarding header.
 *
 * Walks the header right to left, skipping trusted proxies, so a client can't prepend its own
 * entries. Falls back to the peer when the peer isn't trusted or the header holds nothing usable.
 */
export function clientAddressFrom(
  peerAddress: string,
  headerValue: string | undefined,
  trustedProxies: readonly string[],
): string {
  const peer = canonicalAddress(peerAddress);
  let clientAddress = peer;

  if (headerValue !== undefined && isTrustedProxy(peer, trustedProxies)) {
    const hops = headerValue
      .split(',')
      .map((hop) => hop.trim())
      .reverse();
    for (const hop of hops) {
      const address = parseAddress(hop);
      if (address === null) {
        break;
      }
      clientAddress = address.toString();
      if (!isTrustedProxy(clientAddress, trustedProxies)) {
        break;
      }
    }
  }

  return clientAddress;
}

/** A resolver for `options`, reading the socket's peer address and the configured header. */
export function createClientAddressResolver(options: ClientAddressOptions): ClientAddressResolver {
  return (request) => {
    const headerValue = request.headers[options.header];
    return clientAddressFrom(
      request.socket.remoteAddress ?? '',
      Array.isArray(headerValue) ? headerValue.join(',') : headerValue,
      options.trustedProxies,
    );
  };
}
