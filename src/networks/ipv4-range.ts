/**
 * networks/ipv4-range.ts — IPv4 CIDRs as numeric ranges, for overlap checks.
 */

const IPV4_BITS = 32;
const IPV4_CIDR = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/;

export interface Ipv4Range {
  /** The first and last address, as unsigned integers. */
  first: number;
  last: number;
  prefixLength: number;
  /** The text is already in its one standard form: a prefix, no host bits, no leading zeros. */
  isCanonical: boolean;
}

/** Parse `a.b.c.d/n`, or `a.b.c.d` as a /32. Null when the text is neither. */
export function parseIpv4Range(text: string): Ipv4Range | null {
  const match = IPV4_CIDR.exec(text);
  if (match === null) {
    return null;
  }

  const octets = match.slice(1, 5).map(Number);
  const prefixLength = match[5] === undefined ? IPV4_BITS : Number(match[5]);
  if (octets.some((octet) => octet > 255) || prefixLength > IPV4_BITS) {
    return null;
  }

  // Multiplied, not shifted: JavaScript's bitwise operators are signed above 127.255.255.255.
  const address = octets.reduce((total, octet) => total * 256 + octet, 0);
  const size = 2 ** (IPV4_BITS - prefixLength);
  const first = address - (address % size);

  return {
    first,
    last: first + size - 1,
    prefixLength,
    isCanonical: first === address && text === `${octets.join('.')}/${prefixLength}`,
  };
}

/** Whether two ranges share any address. */
export function rangesOverlap(left: Ipv4Range, right: Ipv4Range): boolean {
  return left.first <= right.last && right.first <= left.last;
}
