# The Exported IP Blocklist (RBL)

**Sources:** URLhaus was removed on 26 Oct 2026 — its feed returns HTTP 410. The source list is to
be reviewed after cutover. The `urls` extraction kind is kept for that review.

ThreatsHub was disabled on 16 Dec 2026, also for HTTP 410. Its entry stays in `RBL_SOURCES`
(`src/blocklist/import.ts`) with `isDisabled: true`, so it isn't downloaded or reported. To re-enable
it, check the URL works and remove that flag.

**Status:** ported from SpamShield 2 (`src/cli/blocklist.js`, `src/cli/housekeeping.js`,
`scripts/update-blocklist.sh`) and verified byte-identical against it, then changed once on
purpose: always-allowed addresses are never written (§4). Read §4 before changing anything else.

**Code:** `src/blocklist/import.ts`, `src/blocklist/create.ts`, `src/db/housekeeping.ts`,
`src/cli/commands/blocklist.ts`, `bin/update-blocklist.sh`. Tests: `tests/blocklist.test.ts`.

---

## 1. What it is

A plain-text file, one address per line, at `${SS3_BLOCKLIST_DIR}/ip-block-list.txt`. Firewalls and
other systems download it. It combines third-party RBLs with SpamShield's own abuse history, minus
trusted networks.

## 2. The pipeline

```
ss3 blocklist update           =   blocklist import  →  blocklist create  →  metrics refresh  →  db clean
ss3 blocklist update --daily   =   networks import  →  asns import  →  the same four steps
```

There are two kinds of import:

- **Immediate:** the RBLs below, on every run.
- **Daily:** the Spamhaus DROP ranges ([imported-networks.md](imported-networks.md)) and the datacenter
  ASNs ([datacenter-asns.md](datacenter-asns.md)), only with `--daily`. If one fails, the error is logged,
  the rest of the run continues, and the command exits with code 1.

`--import-only` stops after the imports, without writing the list or cleaning the database.

Run every two hours from cron via `bin/update-blocklist.sh`, with one run a day passing `--daily`. Don't
let the two entries overlap:

```
0 4 * * *          /path/to/spamshield3/bin/update-blocklist.sh --daily >> /var/log/spamshield-blocklist.log 2>&1
0 0,2,6-22/2 * * * /path/to/spamshield3/bin/update-blocklist.sh >> /var/log/spamshield-blocklist.log 2>&1
```

The script takes the same two options, and adds only the glue that lives
outside Node: loading nvm, `chown`ing the file to the web group, and flushing the
`sssrv_rbl_timestamp` transient on the WordPress site (`WP_SITE_DIR`, empty to skip).

### `blocklist import`

Downloads five public RBLs, combines and de-duplicates them, drops exact `127.0.0.1` and
`0.0.0.0`, folds in `SS3_RBL_SIDELOAD_FILE` if set, and **replaces** `imported_blocklist` in one
transaction. One failed source is logged and skipped; if *every* source fails the table is left
alone. `--dry-run` downloads and reports without writing.

| Source | Extraction |
|---|---|
| blocklist.de, neblink, greensnow | every non-empty line, verbatim |
| StopForumSpam (`.zip`, via system `unzip`) | lines that are exactly an IPv4 address |
| IPThreat (`.gz`) | the first column, if it contains an IPv4 address |

### `blocklist create`

One query unions four inputs, in this order: admin always-allow entries, `imported_blocklist`,
`ip_always_block` (both as one hard block each), and `ip_log` aggregated per address. Each row is
then decided:

1. already decided → skip
2. not a valid address → skip (and remember)
3. every total zero → skip
4. always-allowed (by an active admin licence) → exempt; its `ip_log` history is kept
5. trusted provider → exempt, and queue its `ip_log` rows for deletion
6. otherwise block if `hardBlocks ≥ 1` or `failedLogins × 0.3 + vulnProbes + abuses ≥ 5`

**Neither a trusted nor an always-allowed address is ever written.** The always-allow set is
collected from the whole result before any row is decided, so query order cannot defeat it, and
addresses are compared in canonical form, so IPv6 spellings match. `tests/blocklist.test.ts`
checks this across every ordering of a mixed row set.

The file is written to a temp name and renamed into place. Then the queued `ip_log` deletes run.
`--dry-run` writes to the system temp directory and deletes nothing.

Trusted providers come from `createConfiguredTrustedProviders`, the same registry the API scores
with, so `SS3_HEADWALL_API_*` and `SS3_EXCLUDE_AI_CRAWLERS_FROM_TRUSTED` mean the same thing in both.

If `SS3_HEADWALL_API_*` is set and your own hosts can't be loaded, the list isn't rebuilt, because those hosts
could end up in it. The previous file stays, and the command exits with code 1. `blocklist update` still
runs `db clean`.

### `metrics refresh`

Updates the daily activity totals ([metrics.md](metrics.md)), before `db clean` deletes old events. If it fails, the
error is logged, `db clean` still runs, and the command exits with code 1.

### `db clean`

Retention purges, in days, overridable with `SS3_RETAIN_*_DAYS`: expired always-allow; messages 4;
spam 46; network abuse 91; vuln probes 91; failed logins 46; hard blocks 101; API call log 90.
Then the classification scrub: personal data in v3 classifications older than
`SS3_CLASSIFICATION_RAW_RETENTION_DAYS` (30) is replaced with salted hashes ([privacy.md](privacy.md)).

## 3. Verification (26 October 2026)

Against ss2's own CLI on a production snapshot, same database, same environment:

- `create --dry-run`: **byte-identical file** with the AI-crawler switch off (555,520 addresses)
  and on (555,989), and identical "Not blocking" tallies.
- `import`: **identical `imported_blocklist`** (53,656 rows, per-source counts equal; URLhaus
  already failing with 410 on both sides, so its removal changes nothing).
- `blocklist update` for real: 58 s end to end on the snapshot.

## 4. Divergence from ss2, and preserved quirks

**Fixed on 26 October 2026: always-allowed addresses are never exported.** In ss2 the
"every total zero" test came first, and always-allow rows always pass it, so the exemption never
fired and an allowed address was still blocked by its other rows. On the 26 Oct snapshot that put
two allowed addresses in the published list. After the fix, ss3's file is ss2's minus exactly those
two. Unlike ss2's unreached branch, ss3 does **not** delete
an allowed address's `ip_log` history; it only leaves the address out of the file.

The rest are preserved and pinned in `tests/blocklist.test.ts`. Changing one changes the list.

- **Spam never blocks.** `totalSpams` is summed but no rule reads it; `abuseThresholds.spam` (10)
  is unused here.
- **Only blocked, trusted, allowed and invalid addresses are remembered**, so other duplicates are
  evaluated again.
- **Trusted addresses listed by a third-party RBL reappear every run** in the "to remove from
  ip_log" count, because `imported_blocklist` is rebuilt each time.
- `imported_blocklist` lines from "verbatim" sources are not validated on import; invalid ones are
  dropped at step 2 of `create`.

## 5. Moving from SpamShield 2

Set `SS3_BLOCKLIST_DIR` in `.env` to the directory the web server publishes (ss2 uses
`/var/local/spamshield`), point the cron entry at `bin/update-blocklist.sh`, and remove ss2's. Never run both: each rewrites the same
file and `imported_blocklist`.
