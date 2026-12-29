/**
 * reputation/types.ts — the types the reputation engine is built from.
 *
 * ⚠ The field names are returned by the legacy API, so renaming one breaks clients.
 */

/** The five per-address event tallies, as the UNION aggregate returns them. */
export interface IpEventCounters {
  spams: number;
  failedLogins: number;
  networkAbuses: number;
  vulnProbes: number;
  hardBlocks: number;
}

/** MaxMind city/country enrichment, in ss2's `getGeoData` shape. */
export interface GeoData {
  ipAddress: string;
  continent: string | null;
  continentName: string | null;
  country: string | null;
  country3: string | null;
  countryName: string | null;
  city: string | null;
  timeZone: string | null;
  latitude: number;
  longitude: number;
  source: string | null;
  /**
   * ⚠ ss2 sets this on the record but `getIpAddressReputation` never copies it
   * into its result. Kept because the geo adapter is shared with event logging,
   * which does read it.
   */
  countryCode2?: string;
}

/** MaxMind ASN enrichment. Both fields are null when the IP has no ASN record. */
export interface AsnData {
  asn: number | null;
  asnOrg: string | null;
}

/**
 * A GeoIP source. Injected so the calculator and its tests never touch the
 * `.mmdb` files — and so the differential can hand both engines the same lookup.
 */
export interface GeoIpLookup {
  getGeoData(ipAddress: string): GeoData;
  getAsnData(ipAddress: string): AsnData;
}

/**
 * The trusted-network-provider check (`@headwall/trusted-network-providers`).
 *
 * Returns the provider name for an IP belonging to a known-good network
 * (search-engine crawlers, monitoring services), or null.
 */
export interface TrustedProviderLookup {
  getTrustedProvider(ipAddress: string): string | null;
}

/** ss2's `result.score` block. */
export interface ReputationScore {
  value: number;
  description: string;
  isOk: boolean;
}

/** The full reputation object, field for field as ss2 builds it. */
export interface IpReputation {
  ipAddress: string;
  country: string | null;
  country3: string | null;
  countryName: string | null;
  continent: string | null;
  continentName: string | null;
  city: string | null;
  geoSource: string | null;
  asn: number | null;
  asnOrg: string | null;
  isDataCenter: boolean;
  isAlwaysAllowed: boolean;
  isSpammer: boolean;
  isHeavySpammer: boolean;
  isLoginBruteForcer: boolean;
  isNetworkAbuser: boolean;
  isVulnProber: boolean;
  isHardBlocked: boolean;
  isBadNetwork: boolean;
  score: ReputationScore;
  isCountryTainted: boolean;
  latitude: number;
  longitude: number;
  trustedSource: string | null;
}

/**
 * Everything the calculator needs, already gathered.
 */
export interface ReputationInputs {
  ipAddress: string;
  /**
   * The event totals, or null when the address has no `ip_log` row.
   *
   * ⚠ Null isn't the same as all zeros: a row of zeros still runs the counter step.
   */
  counters: IpEventCounters | null;
  /** True when the address has a row in `ip_always_allow` for this licence. */
  isOnAlwaysAllowList: boolean;
  geo: GeoData;
  asn: AsnData;
  isDataCenter: boolean;
  /** The matching CIDR from `bad_networks`, or null. */
  badNetwork: string | null;
  /** The provider name from the trusted-network check, or null. */
  trustedProvider: string | null;
}
