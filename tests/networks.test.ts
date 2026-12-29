/**
 * Allowed networks and the client address behind trusted proxies.
 */

import {
  isAddressAllowed,
  normaliseNetwork,
  normaliseNetworkList,
  parseAddress,
} from '../src/auth/networks.js';
import { clientAddressFrom } from '../src/http/client-address.js';

describe('normaliseNetwork', () => {
  it('turns addresses into host networks and CIDRs into their network address', () => {
    expect(normaliseNetwork('203.0.113.7')).toBe('203.0.113.7/32');
    expect(normaliseNetwork(' 203.0.113.7/24 ')).toBe('203.0.113.0/24');
    expect(normaliseNetwork('2001:DB8::1')).toBe('2001:db8::1/128');
    expect(normaliseNetwork('2001:db8:1::/32')).toBe('2001:db8::/32');
    expect(normaliseNetwork('::ffff:192.0.2.1')).toBe('192.0.2.1/32');
  });

  it('rejects anything that is not an address or CIDR', () => {
    for (const value of [
      '',
      'example.com',
      '10.0.0.0/33',
      '2001:db8::/129',
      '1',
      '10.0.0.0/8/8',
      '10.0.0.0/x',
    ]) {
      expect(normaliseNetwork(value)).toBeNull();
    }
  });

  it('normalises a list, de-duplicated, naming the invalid entries', () => {
    expect(normaliseNetworkList(['10.0.0.1/8', '10.0.0.0/8', 'nope'])).toEqual({
      networks: ['10.0.0.0/8'],
      invalid: ['nope'],
    });
  });
});

describe('isAddressAllowed', () => {
  it('allows everything when there are no networks', () => {
    expect(isAddressAllowed('198.51.100.9', [])).toBe(true);
    expect(isAddressAllowed('', [])).toBe(true);
  });

  it('matches IPv4, IPv6 and IPv4-mapped IPv6 against the right family', () => {
    const networks = ['203.0.113.0/24', '2001:db8::/32'];
    expect(isAddressAllowed('203.0.113.200', networks)).toBe(true);
    expect(isAddressAllowed('::ffff:203.0.113.200', networks)).toBe(true);
    expect(isAddressAllowed('2001:db8:5::1', networks)).toBe(true);
    expect(isAddressAllowed('198.51.100.9', networks)).toBe(false);
    expect(isAddressAllowed('2001:db9::1', networks)).toBe(false);
  });

  it('allows nothing for an unparseable address or a malformed stored network', () => {
    expect(isAddressAllowed('', ['203.0.113.0/24'])).toBe(false);
    expect(isAddressAllowed('203.0.113.1', ['garbage'])).toBe(false);
  });

  it('parses only strict addresses', () => {
    expect(parseAddress('127.1')).toBeNull();
    expect(parseAddress('0x7f.0.0.1')).toBeNull();
    expect(parseAddress('127.0.0.1')?.toString()).toBe('127.0.0.1');
  });
});

describe('clientAddressFrom', () => {
  const LOOPBACK = ['127.0.0.1/32', '::1/128'];

  it('ignores the header from an untrusted peer', () => {
    expect(clientAddressFrom('198.51.100.9', '203.0.113.6', LOOPBACK)).toBe('198.51.100.9');
    expect(clientAddressFrom('198.51.100.9', '203.0.113.6', [])).toBe('198.51.100.9');
  });

  it('believes the header from a trusted proxy', () => {
    expect(clientAddressFrom('127.0.0.1', '203.0.113.6', LOOPBACK)).toBe('203.0.113.6');
    expect(clientAddressFrom('::ffff:127.0.0.1', '2001:db8::6', LOOPBACK)).toBe('2001:db8::6');
  });

  it('takes the right-most untrusted hop, so a client cannot prepend its own', () => {
    expect(clientAddressFrom('127.0.0.1', '10.9.9.9, 203.0.113.6', LOOPBACK)).toBe('203.0.113.6');
    expect(clientAddressFrom('127.0.0.1', '203.0.113.6, 127.0.0.1', LOOPBACK)).toBe('203.0.113.6');
  });

  it('falls back to the peer when the header is missing or junk', () => {
    expect(clientAddressFrom('127.0.0.1', undefined, LOOPBACK)).toBe('127.0.0.1');
    expect(clientAddressFrom('127.0.0.1', 'unknown', LOOPBACK)).toBe('127.0.0.1');
  });
});
