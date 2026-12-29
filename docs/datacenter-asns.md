# Datacenter ASNs

**Audience:** anyone running an instance, or changing how `isDataCenter` is decided.

**Code:** `src/asns/`, `src/lookups/datacenter-asns.ts`, `src/lookups/datacenter-asns-sources.ts`,
`src/cli/commands/asns.ts`, `tools/build-datacenter-asns.ts`. Tests: `tests/imported-asns.test.ts`,
`tests/lookups.test.ts`.

## What it does

An address is a datacenter address (`isDataCenter: true`) when GeoLite2-ASN puts it in a network whose
ASN is on our list. The list is two sets added together:

- **The shipped list**, `src/data/datacenter-asns.json`. It is always in use, so an instance that never
  imports anything still has a good list.
- **The imported ASNs**, replaced by `ss3 asns import`. They catch hosting companies that started after
  the release was built.

**What uses it:** registrations score +1, and a further +10 if the caller sets
`policy.blockDataCenters`. Everywhere else the flag is reported and never scored.

## The source

[ipverse/as-metadata](https://github.com/ipverse/as-metadata) (CC0, updated daily) gives every ASN a
category and a network role. We keep those that are:

- category `hosting`, **and**
- role `stub` or `access_provider`

The role matters. ipverse also calls some business ISPs `hosting`, and those mostly have a transit or
content role. Measured on 18 December 2026 against the development data, as the share of distinct
addresses flagged:

| Addresses | Before ipverse | All `hosting` | `stub` and `access_provider` |
|---|---|---|---|
| Ham senders (129) | 11.6% | 16.3% | 11.6% |
| Spam senders (575) | 53.4% | 64.9% | 63.7% |

A few small ISPs are still flagged.

## Commands

| Command | Does |
|---|---|
| `ss3 asns import` | Download, check and replace the imported ASNs |
| `ss3 asns import --dry-run` | Download and check only |
| `ss3 asns import --force` | Accept an unusual number of ASNs. Every other check still applies |
| `ss3 asns status` | Each source, its size and its last import |
| `ss3 asns clear ipverse` | Remove the imported ASNs; the shipped list stays |

Run it once a day, with `bin/update-blocklist.sh --daily` ([blocklist.md](blocklist.md) §2). The download
is about 70 MB, and the import needs about 550 MB of memory for a moment.

Each worker picks up a change at its next `datacenter-asns` reload, up to 25 minutes later. Reload the
app to apply it at once.

## Checks

The import is refused (exit code 4), and the stored ASNs kept, if:

- the feed isn't a JSON array, or any record has no ASN or no metadata
- there are fewer than 5,000 datacenter ASNs, or the number moved by more than 20%
- the feed's newest announcement is more than 14 days old

A failed download exits with code 1, and also keeps the stored ASNs. Imported ASNs don't expire: a
hosting company's ASN rarely becomes anything else.

## Regenerating the shipped list

Do this before a release. The JSON is generated, never hand-edited:

```bash
npm run build:datacenter-asns -- --dry-run   # fetch and merge, print the summary
npm run build:datacenter-asns                # rewrite src/data/datacenter-asns.json
```

It merges `CORE_DATACENTER_ASNS` with three public lists (brianhama/bad-asn-list, X4BNet/lists_vpn and
ipverse), deduplicated by ASN, first name wins. A source that can't be fetched is skipped and drops out of
`_sources`, so read the summary and the diff.

To add an ASN that every source misses, add it to `CORE_DATACENTER_ASNS`, regenerate and deploy. Find an
address's ASN with `mmdblookup --file /var/lib/GeoIP/GeoLite2-ASN.mmdb --ip <address>`.
