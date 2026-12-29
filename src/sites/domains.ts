/**
 * sites/domains.ts — turning an `X-Caller` value into a site domain.
 *
 * See `docs/accounts-sites-and-keys.md` (*Sites*). Legacy keeps its own caller-host normalisation
 * (`sanitiseCallerHost`) for logging and allow-list group names; sites always use this one.
 */

/** The longest domain name DNS allows. */
const MAX_DOMAIN_LENGTH = 253;

/** One DNS label: letters, digits and inner hyphens, at most 63 characters. */
const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A top-level label: letters, or a punycode `xn--` label. */
const TOP_LEVEL_LABEL_PATTERN = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** Normalise `X-Caller` to a site domain: lower-case, no scheme, port, path or leading `www.`. */
export function normaliseCallerDomain(value: string): string {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/:].*$/, '')
    .replace(/[^a-z0-9.-]/g, '');
  return host.startsWith('www.') ? host.slice(4) : host;
}

/** Whether a normalised value is a domain a site can have: dotted labels ending in a real TLD. */
export function isSiteDomain(domain: string): boolean {
  const labels = domain.split('.');
  const topLevelLabel = labels[labels.length - 1] ?? '';

  return (
    domain.length <= MAX_DOMAIN_LENGTH &&
    labels.length >= 2 &&
    labels.every((label) => LABEL_PATTERN.test(label)) &&
    TOP_LEVEL_LABEL_PATTERN.test(topLevelLabel)
  );
}

/** The site domain an `X-Caller` value names, or null for a server name, IP address or junk. */
export function siteDomainFrom(callerHeader: string | null | undefined): string | null {
  const domain = typeof callerHeader === 'string' ? normaliseCallerDomain(callerHeader) : '';
  return isSiteDomain(domain) ? domain : null;
}

/** The legacy allow-list group name a site's domain would have had (`example.co.uk` → `example-co-uk`). */
export function allowListGroupFor(domain: string): string {
  return domain.replace(/\./g, '-');
}
