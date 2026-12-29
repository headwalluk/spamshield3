/**
 * Site domains from X-Caller: normalisation, validation and the legacy group name.
 */

import {
  allowListGroupFor,
  isSiteDomain,
  normaliseCallerDomain,
  siteDomainFrom,
} from '../src/sites/domains.js';

describe('normaliseCallerDomain', () => {
  it('lower-cases and strips www., scheme, port and path', () => {
    expect(normaliseCallerDomain('WWW.Example.COM')).toBe('example.com');
    expect(normaliseCallerDomain('https://www.example.com:8443/contact')).toBe('example.com');
  });
});

describe('isSiteDomain', () => {
  it.each(['example.com', 'example.co.uk', 'shop.example-store.com', 'xn--bcher-kva.example'])(
    'accepts %s',
    (domain) => {
      expect(isSiteDomain(domain)).toBe(true);
    },
  );

  it.each([
    ['a server name', 'web7'],
    ['an Apache default vhost', '000-default'],
    ['an IPv4 address', '192.0.2.10'],
    ['an empty value', ''],
    ['a leading hyphen', '-example.com'],
    ['an empty label', 'example..com'],
    ['a numeric TLD', 'example.123'],
    ['a trailing dot', 'example.com.'],
  ])('rejects %s', (_description, domain) => {
    expect(isSiteDomain(domain)).toBe(false);
  });

  it('rejects a name longer than DNS allows', () => {
    expect(isSiteDomain(`${'a.'.repeat(127)}com`)).toBe(false);
  });
});

describe('siteDomainFrom', () => {
  it('normalises then validates', () => {
    expect(siteDomainFrom('https://WWW.Example.co.uk/contact')).toBe('example.co.uk');
    expect(siteDomainFrom('web7')).toBeNull();
    expect(siteDomainFrom(undefined)).toBeNull();
    expect(siteDomainFrom(null)).toBeNull();
  });
});

describe('allowListGroupFor', () => {
  it('replaces dots with hyphens, as the plugin named groups', () => {
    expect(allowListGroupFor('shop.example.co.uk')).toBe('shop-example-co-uk');
  });
});
