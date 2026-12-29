/**
 * email/addresses.ts — find email addresses in text and reduce them to one comparable form.
 *
 * See `docs/rules.md` (*Blocked email addresses*). Both sides of a `blocked_emails` match go
 * through `normaliseEmailAddress`, so every spelling of one inbox meets the same row.
 */

/** RFC 5321's limits on the local part and the whole address. */
const LOCAL_PART_MAX_LENGTH = 64;
const ADDRESS_MAX_LENGTH = 254;

/**
 * Bounded quantifiers keep the scan linear: an unbounded local part re-scans the whole run from
 * every start position when no domain follows, which is quadratic on a 100 KB body.
 * `g`-flagged, so it is only ever used through `matchAll`, which works on a copy.
 */
const ADDRESS_PATTERN = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8}/g;

/** Domains that are another name for one provider. */
const DOMAIN_ALIASES: Readonly<Record<string, string>> = Object.assign(
  Object.create(null) as Record<string, string>,
  { 'googlemail.com': 'gmail.com' },
);

/** Providers that ignore dots in the local part. */
const DOTLESS_DOMAINS: ReadonlySet<string> = new Set(['gmail.com']);

/** Providers that deliver `name+tag@` to `name@`. */
const PLUS_TAG_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'outlook.com',
  'hotmail.com',
  'hotmail.co.uk',
  'live.com',
  'live.co.uk',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'protonmail.com',
  'proton.me',
  'pm.me',
  'fastmail.com',
  'fastmail.fm',
]);

/** One label of a domain: letters, digits and inner hyphens. */
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** The comparable form of an address, or null when it isn't one. */
export function normaliseEmailAddress(raw: string): string | null {
  let candidate = raw.trim();
  if (candidate.toLowerCase().startsWith('mailto:')) {
    candidate = candidate.slice('mailto:'.length);
  }
  if (candidate.startsWith('<') && candidate.endsWith('>')) {
    candidate = candidate.slice(1, -1).trim();
  }
  candidate = candidate.toLowerCase();

  let normalised: string | null = null;
  const atIndex = candidate.lastIndexOf('@');
  if (atIndex > 0 && candidate.length <= ADDRESS_MAX_LENGTH) {
    let localPart = candidate.slice(0, atIndex);
    let domain = candidate.slice(atIndex + 1);
    domain = DOMAIN_ALIASES[domain] ?? domain;

    if (PLUS_TAG_DOMAINS.has(domain)) {
      const plusIndex = localPart.indexOf('+');
      localPart = plusIndex >= 0 ? localPart.slice(0, plusIndex) : localPart;
    }
    if (DOTLESS_DOMAINS.has(domain)) {
      localPart = localPart.replaceAll('.', '');
    }

    const labels = domain.split('.');
    const isDomainValid = labels.length >= 2 && labels.every((label) => DOMAIN_LABEL.test(label));
    const isLocalPartValid =
      localPart !== '' && localPart.length <= LOCAL_PART_MAX_LENGTH && !/[\s@]/.test(localPart);
    if (isDomainValid && isLocalPartValid) {
      normalised = `${localPart}@${domain}`;
    }
  }
  return normalised;
}

/** The distinct normalised addresses in a block of text, in the order first seen. */
export function extractEmailAddresses(text: string): string[] {
  const found = new Set<string>();
  if (text.includes('@')) {
    for (const match of text.matchAll(ADDRESS_PATTERN)) {
      // A sentence ending straight after an address leaves its full stop on the domain.
      const trimmed = match[0].replace(/[.-]+$/, '');
      const normalised = normaliseEmailAddress(trimmed);
      if (normalised !== null) {
        found.add(normalised);
      }
    }
  }
  return [...found];
}
