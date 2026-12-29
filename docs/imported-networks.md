# Imported Networks (Spamhaus DROP)

**Audience:** anyone running an instance, or changing how third-party network ranges are imported.

**Code:** `src/networks/`, `src/lookups/bad-networks.ts`, `src/cli/commands/networks.ts`,
`bin/update-blocklist.sh`. Tests: `tests/imported-networks.test.ts`, `tests/lookups.test.ts`.

## What it does

`ss3 networks import` downloads the DROP list from
[The Spamhaus Project](https://www.spamhaus.org/blocklists/do-not-route-or-peer/): IPv4 ranges run by
criminal operations. They are merged with the hand-entered `bad_networks` rows, and used in two places:

- **Scoring.** A sender inside a range is in a bad network: reputation 0, on every route. A trusted
  provider or the caller's always-allow list still wins.
- **`GET /bad-networks`.** `badNetworks` holds both sets. Anything that feeds it to a firewall will
  block the imported ranges too. `networkSources` holds the credit and copyright text, which Spamhaus
  asks to be kept with the data.

Nothing is imported until you run the command. Hand-entered rows are never changed by it.

## Commands

| Command | Does |
|---|---|
| `ss3 networks import` | Download, check and replace the stored ranges |
| `ss3 networks import --dry-run` | Download and check only |
| `ss3 networks import --force` | Accept an unusual number of ranges. Every other check still applies |
| `ss3 networks status` | Each source, its size, and its age |
| `ss3 networks clear spamhaus-drop` | Remove the ranges |

Run the import **once a day**, from cron, with `bin/update-blocklist.sh --daily`
([blocklist.md](blocklist.md) §2). Spamhaus asks for no more than that, so the other runs leave it out.

Each worker picks up a change at its next `bad-networks` reload, up to 22 minutes later. Reload the app
to apply it at once.

## Checks

The whole import is refused (exit code 4), and the stored ranges kept, if:

- any line isn't JSON, or is neither a range nor complete metadata
- the number of ranges differs from the feed's own count. Repeats are counted, then stored once
- any range isn't an IPv4 CIDR in standard form, is wider than `/10`, or overlaps reserved space
- there are fewer than 1,000 ranges, or the number moved by more than 20%
- the feed hasn't been republished for 14 days

A failed download exits with code 1, and also keeps the stored ranges.

A range that overlaps a trusted provider is withheld, and the rest are imported. A range holding a
permanent always-allow address is imported, with a warning.

## Expiry

Ranges change hands, so an old copy does harm. 14 days after the last successful import, the ranges stop
being used for scoring and stop being returned. The app logs an error, and `ss3 networks status` says
`EXPIRED`. The next successful import brings them back.

## Undo

1. Take `--daily` off the cron entry, or the ranges will return. This also stops the daily ASN import.
2. Run `ss3 networks clear spamhaus-drop`.
3. Reload the app.
4. Refresh any firewall that was built from `GET /bad-networks`.
