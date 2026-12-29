/**
 * Allow-list admin pins — address matching and the unscoped-delete guard.
 */

import { addressCandidates, assertSingleLicence, parseLicenceId } from '../src/admin/allow-list.js';

describe('addressCandidates', () => {
  it('matches an IPv4 address as typed', () => {
    expect(addressCandidates(' 203.0.113.7 ')).toEqual(['203.0.113.7']);
  });

  it('adds the compact form of an expanded IPv6 address, which is how rows are stored', () => {
    expect(addressCandidates('2001:0db8:0000:0000:0000:0000:0000:0001')).toEqual([
      '2001:0db8:0000:0000:0000:0000:0000:0001',
      '2001:db8::1',
    ]);
  });

  it.each(['example.com', '1.2.3', '203.0.113.256', ''])('rejects "%s"', (text) => {
    expect(() => addressCandidates(text)).toThrow('is not an IP address');
  });
});

describe('parseLicenceId', () => {
  it('is undefined when the option is absent', () => {
    expect(parseLicenceId(undefined)).toBeUndefined();
  });

  it('parses a whole number', () => {
    expect(parseLicenceId('101')).toBe(101);
  });

  it.each(['abc', '0', '-1', '12.5', ''])('rejects "%s"', (text) => {
    expect(() => parseLicenceId(text)).toThrow('--licence must be a licence id');
  });
});

describe('assertSingleLicence', () => {
  it('allows matches on one licence', () => {
    expect(() => assertSingleLicence([101, 101], 'x')).not.toThrow();
  });

  it('refuses matches spanning licences, naming them', () => {
    expect(() => assertSingleLicence([202, 101, 202], 'Group "web6"')).toThrow(
      'Group "web6" is on 2 licences (101, 202). Choose one with --licence <id>.',
    );
  });
});
