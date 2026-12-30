# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

SpamShield 3 is a TypeScript / Fastify / knex rebuild of SpamShield 2. The scoring target was
`v2.25.0`; the response contract tracks `v2.27.0`, which added sender metadata without moving any
score. Both pins still hold against spamshield2's current `v2.28.0`: the four releases since only
touched `src/config.js` and one provider's test addresses, moving no scoring constant, threshold or
reputation band. Until `1.0.0` the entries below are build progress rather than released features.

## [Unreleased]

## [3.14.0] - 2026-12-30

**Deploy:** `npm ci`, build, `ss3 db migrate` and reload. Migration 014 only adds a table. The next blocklist job
fills it; to fill it straight away, run `ss3 metrics refresh`. There are no new settings.

### Added

- **`GET /v3/metrics`** returns the instance's daily totals of spam, failed logins, vulnerability probes and network
  abuse, for a chart. It needs the `instance-metrics` scope. `features.metrics` in `/v3/capabilities` is now `true`.
- **`ss3 metrics refresh`** brings those totals up to date. `ss3 blocklist update` does it too.

### Changed

- The landing page at `GET /` uses the new SpamShield logo, icon, colours and typeface (IBM Plex Sans, SIL OFL,
  licence alongside). The Inter and JetBrains Mono fonts are gone.
- **The name is written "SpamShield", one word, everywhere.** That includes `name` in the JSON reply at `GET /`,
  now `SpamShield 3`. The `spam-shield-hints` field keeps its name.
- **Documentation:** `docs/deployment.md` covers systemd as well as PM2.
- **Documentation:** `docs/api-v3.md` is checked against the code and corrected: scopes with no route yet, how
  the `ip` verdict is decided, what is stored, which links are trusted, and how provisioning validates requests.
  It now says when a client should let a submission through unchecked.
- **Dependencies:** `fastify` 5.12.10, `qs` 6.17.2 and the development tools, with their indirect packages. Legacy
  scores are byte-identical before and after, and the `/v3` comparison is clean. `npm audit --omit=dev` is clean. One
  moderate advisory remains in `minimatch`, a development tool, until its fix is a week old. `ajv` 8.21 and
  `node-cron` 4.7 are held back for the same reason.

### Fixed

- **The steps for undoing a release** ran `ss3 db rollback` from the older version, which refuses because it doesn't
  have the newer migration files. The steps now run it from the newer one.

## [3.13.0] - 2026-12-29

**Deploy:** run `chmod 600 .env` first. The server and `ss3` now refuse to start otherwise. Then `npm ci`,
build, `ss3 db migrate` and reload. Migration 012 adds nothing to a database that is already in use, and 013
adds a column to `classifications`.

**The next blocklist job will scrub old classifications.** Until now it never did, although the
documentation said so. Personal data in `/v3` classifications older than
`SS3_CLASSIFICATION_RAW_RETENTION_DAYS` (30) is replaced with hashes, which can't be undone. Raise the setting
first to keep it for longer.

If the blocklist job should flush a WordPress site's RBL timestamp, set `WP_SITE_DIR` in the command that
runs `bin/update-blocklist.sh`. It no longer has a default.

### Security

- The server and `ss3` refuse to start if `.env` can be read or written by anyone but its owner. The
  message gives the file's mode and the `chmod` that fixes it.
- `mysql2` is updated to 3.27.0 for GHSA-f763-mv98-7rv9: SQL injection on a database server running in
  `NO_BACKSLASH_ESCAPES` mode, which is not the default.
- **The nightly job scrubs old classifications.** `ss3 blocklist update` only purged; the scrub ran only with
  `ss3 db clean`.
- **The scrub no longer keeps text around an email address.** A field such as "write to me at ..." was
  stored whole in the rule-level detail. Rows already scrubbed are done again by the next run.
- **A password sent inside a compound field is no longer stored.** It was left out of the request, but could
  be kept in the rule-level detail.
- A failed query no longer writes its values, which could include an API key or a message, to the log.
- Unexpected errors no longer send database or driver text to the caller, on `/health/db`, the legacy `/ip`
  routes or any other legacy route.
- Only the user who runs `ss3 db backup` can read the file.

### Changed

- `bin/update-blocklist.sh` has no default `WP_SITE_DIR`, so it flushes no website cache unless told to.
- **Documentation:** the README is now an introduction and an index. New pages cover getting started,
  configuration, deployment, the CLI, changing the rules, personal data, the legacy API and development.
  The operator half of `docs/api-v3.md` has moved into them.
- Comments are short and cite `docs/`, including the new `docs/parity.md`. Test fixtures are invented.
- `ss3` draws its own tables, without colour, so piped output is plain text. `cli-table3` is gone, and so
  is `supertest`, which nothing used.

### Fixed

- **A new database can start the server.** Migration `012` adds the call types it needs, and a country list
  with no country scored. It adds only what is missing. No spam rules are included.
- `ss3 db import-ss2-rules` no longer replaces `api_call_types`, which deleted the rows `/v3` needs.
- **`ss3 db backup` fails if `mysqldump` is killed part-way.** It reported success and pointed
  `latest.sql.gz` at the incomplete file. A failed backup now always removes its file. `ss3 db restore` had
  the same fault with `mysql`.
- **A database problem prints one plain message.** Starting before migrating, or with a wrong password, also
  printed knex's stack traces, and `ss3` printed them to stdout. They now appear only at log level `debug`.
- `ss3` no longer prints a stack trace when its output is closed early, as `| head` does. It exits 141.
- **Your own hosts can't drop off the trusted list unnoticed.** A list with no usable address no longer
  replaces a good one. If none can be loaded, the server tries again every minute, and `ss3 blocklist create`
  stops and keeps the previous file, which could otherwise have listed those hosts.
- Adding an address to the always-allow list replaces the old entry in one transaction, so a failure leaves it
  in place.
- A key for a website with a name over 100 characters can be created on a database in strict mode.
- Two backups started in the same second no longer overwrite each other. The second one fails.

## [3.12.1] - 2026-12-20

**Deploy:** no migration and no settings change.

### Fixed

- `ss3` commands that fail after querying the database now exit. `ss3 bad-phrase add` with a phrase
  that is already listed printed its message, then hung until Ctrl+C; account, licence, site,
  provisioning, lookup and message commands could hang the same way.

## [3.12.0] - 2026-12-18

**Deploy:** `npm ci`, build, `ss3 db migrate` (010 and 011), then reload. The new code won't start
without both migrations. To switch on the Spamhaus DROP ranges and the daily datacenter ASNs, run
`ss3 networks import` and `ss3 asns import` before the reload, and change one of the day's
`bin/update-blocklist.sh` cron runs to `--daily` (`docs/blocklist.md` §2).

### Added

- **Datacenter ASNs are imported daily.** `ss3 asns import` adds hosting networks from ipverse/as-metadata
  to the shipped list, with `status` and `clear` beside it, so new hosting companies are recognised without
  a release. See `docs/datacenter-asns.md`.
- **`ss3 blocklist update --daily` and `--import-only`**, and the same options on
  `bin/update-blocklist.sh`. `--daily` also runs the DROP and ASN imports.
- **Spamhaus DROP ranges as bad networks.** `ss3 networks import` downloads, checks and stores them, with
  `status` and `clear` beside it. Senders inside them score as a bad network on every route, and
  `GET /bad-networks` includes them in `badNetworks`, so a firewall built from that list will block them.
  Ranges expire 14 days after the last successful import. See `docs/imported-networks.md`.
- `GET /bad-networks` has a `networkSources` key with the credit and copyright text for imported ranges.

This is an agreed exception to score parity, for imported ranges only. With none imported, the legacy
snapshot is byte-identical (1,672 rows). With DROP imported, 37 rows change, all from senders inside DROP
and all already spam.

### Changed

- **The shipped datacenter ASN list grows from 948 to 9,496**, none removed, with ipverse as a third
  source. `isDataCenter` is now true for many more hosting addresses, e.g. SolidCore (AS199457). On
  `/v3/classify/registration` those score +1, or +11 with `policy.blockDataCenters`. No contact-form score
  moves: in the legacy snapshot 89 of 1,672 rows change, only in `isDataCenter`.
- **The ThreatsHub blocklist source is disabled**: its feed returns HTTP 410. Its entry stays in
  `RBL_SOURCES` with `isDisabled: true`; remove that flag to bring it back.
- **Bad-network ranges are parsed once per lookup reload**, not on every IP lookup. No score changes;
  it makes room for a much longer list.

### Security

- **`semver` updated to 7.8.6 (runtime, through Fastify) and 6.3.2 (dev)**, for a moderate ReDoS advisory
  (GHSA-rfgr-cjwv-66j6). `npm audit` is clean, dev included. Other available updates are left for a later
  release.

## [3.11.3] - 2026-12-14

**Deploy:** no migration; `npm ci`, build, reload.

### Fixed

- **`ss3 allow-list` (every subcommand) and `ss3 messages list` work again.** Since 3.11.0 they
  failed with "db is not a function", because the command wasn't handed its database.

### Changed

- **The SpamShield 2 database settings are `SS2_DB_*` again**, not `SS3_SS2_DB_*`. The 3.11 names
  still work for now, with a warning each.

No scoring code changed; the v3 differential is clean (1,672 payloads). `npm audit` is clean, dev
included. Available dependency updates are left for a later release, to keep this one to the fix.

## [3.11.2] - 2026-12-08

**Deploy:** no migration; `npm ci`, build, reload.

### Fixed

- **A bad-network address now reports `score.isOk: false`.** ss2 left it `true` beside a score of 0
  and the description "Bad network". This shows in legacy `sender.reputation` and the IP lookup
  routes. The v3 profile already reported `false` by correcting it in the mapper; that
  correction is gone. A trusted provider inside a bad network still reports 1.0 "Trusted",
  `isOk: true`.

Scores are unchanged, because nothing that scores reads `isOk`. The legacy snapshot is
byte-identical (1,672 rows; no corpus sender is in a bad network) and the v3 differential is clean.

### Security

- **Dev-only advisories cleared** by exact `overrides` pins: `cross-spawn` 7.1.2, `glob` 14.0.7,
  `minimatch` 11.0.10. Exact, because the next patch of each is under a week old.

`npm audit` is clean, dev included. Not taken, being under a week old: mysql2 3.26.1,
typescript-eslint 8.75.0, prettier 3.10.2.

## [3.11.1] - 2026-12-04

**Deploy:** no migration; `npm ci`, build, reload.

### Changed

- **`@headwall/trusted-network-providers` 3.6.0** (from 3.4.0).
  - Refreshed ranges: ChatGPT-User 237 → 366 prefixes; BunnyNet and FacebookBot grow slightly.
  - Feeds are fetched without following redirects.
  - An SPF name with no record or several now fails that provider's reload instead of shrinking
    it silently.

Scores are unchanged: the legacy snapshot is byte-identical (1,672 rows) and the v3 differential
is clean. Both runs exclude the AI crawlers, as production does
(`SS3_EXCLUDE_AI_CRAWLERS_FROM_TRUSTED`), so the ChatGPT-User refresh doesn't apply there.
`npm audit --omit=dev` is clean.

## [3.11.0] - 2026-12-04

**Deploy:** no migration; `npm ci`, build, reload. Settings are now named `SS3_*` (`SS3_DB_HOST`, `SS3_PORT`, and so on; `NODE_ENV`
becomes `SS3_ENVIRONMENT`). The old names still work for this release, with one warning each at
start-up, so the reload needs no `.env` change. Rename them before the next release, using
`.env.sample` as the list. Values that used to be ignored now stop start-up: a switch other than
true/false/1/0/yes/no/on/off, a number out of range, a URL that doesn't parse, and an environment
other than `development` or `production`.

### Added

- **`.env.sample`** replaces `.env.example`, listing every setting with its default. A test keeps
  the sample and the settings reader in step.
- **`SS3_LOG_LEVEL`** (`warn`, `info` or `debug`; default `info`). Errors are always logged.
- An `SS3_*` name the build doesn't read is reported at start-up as a likely typo.

### Changed

- **Logging goes through the project's own logger**, one line per entry with a time, level and
  tag. Fastify's built-in logger is off: server errors (500s) are logged once by an `onError`
  hook, and development logs each request at `debug`.
- `.env` is read with Node's `parseEnv`; the `dotenv` dependency is gone. The process environment
  still wins over `.env`.
- **Dependencies:** `@fastify/formbody` 9.0.2 (runtime; the legacy snapshot is byte-identical
  with it). Development: `eslint` 10.16.0, `typescript-eslint` 8.74.0, `eslint-config-prettier`
  10.1.9, `prettier` 3.10.1 and `@types/node` 22.20.7. Every new version, transitive ones
  included, is at least a week old. `mysql2` 3.25/3.26 and `prettier` 3.10.2 wait until they
  are; `@headwall/trusted-network-providers` 3.5.0 is left for a release of its own, as it
  changes the trusted networks. Majors not taken: `typescript` 7, `@types/node` 26.
  `npm audit --omit=dev` is clean.

  Still outstanding, dev only: `cross-spawn`, `minimatch` and `glob` (via `jest`). Their fixed
  versions are less than a week old.
- **Start-up problems an operator can fix are reported plainly**, with no stack trace, and exit
  with code 78 (`EX_CONFIG`). This applies to the server and to `ss3`.
  - Settings: every bad or missing setting in `.env` is listed at once, rather than only the
    first, with a hint where one helps (`openssl rand -hex 32` for `SS3_CLASSIFICATION_HASH_SALT`).
  - Database: a missing table or column says to run `ss3 db migrate` and names the lookup that
    failed. A database that can't be reached or logged in to points at the `SS3_DB_*` settings.
  - Anything else is still printed with its stack trace and exits with 1.
- **No silent exception handling, enforced by lint.** A caught error must be rethrown, logged,
  or tested for the one case expected. Code it found:
  - GeoIP reads: "address not in the database" is still a quiet null, but any other failure, such
    as a corrupt `.mmdb`, is now logged.
  - `bad_networks`: a malformed row is logged once per process instead of being skipped silently
    on every request. IPv6 rows are skipped by an explicit check, not a caught exception.
  - The Headwall Hosting provider's log line for an address it can't parse now says why.
  - Retention: only unparseable stored JSON is marked unreadable; any other error stops the scrub.
- **`ss3` exit codes:** 0 success, 1 failure, 2 usage (unknown command, missing argument; was 1),
  78 bad configuration. `ss3 db shell` exits with the `mysql` client's status, and closes its
  database pool first.
- **Licence file:** `LICENSE` now holds the GNU AGPL v3.0 text; `package.json` names the author.

Scores are unchanged: the legacy snapshot is byte-identical (1,672 rows) and the v3 differential
is clean.

### Development

- The house lint rules: no `return` inside a loop, no swallowed catch, no `return` from
  `.forEach()`, no single-character names, no `process.env` outside `src/config.ts`, no `any`.
  Unused parameters are prefixed `unused`. The rules' own tests run with `npm test`.
- TypeScript adds `noFallthroughCasesInSwitch` and `verbatimModuleSyntax`.
- `AGENTS.md` briefs other agents to write code-analysis reports into `code-analysis/`.
- Settings, the database and the logger are passed in, not imported: `buildApp` and every `ss3`
  command take them as arguments. Tests build their config from fixed values; `.env.test` is gone.

## [3.10.0] - 2026-11-16

**Deploy:** first set `CLASSIFICATION_HASH_SALT` in production's `.env` (`openssl rand -hex 32`).
The server and the CLI, `ss3 db migrate` included, refuse to start without it. Then `npm ci`,
build, `ss3 db migrate` (`007`, `008` and `009`), reload. The server refuses to start until `008`
has added `pattern_rules` and the `classify-registration` call type, and until `009` has added
`blocked_emails`.

### Added

- **Classification retention** (`07` step 4). `ss3 db clean` now scrubs v3 classifications older
  than `CLASSIFICATION_RAW_RETENTION_DAYS` (30). Personal values in `input` become salted
  HMAC-SHA256 hashes: the email keeps its domain, and the IP keeps its /24 or /48, as does
  `client_ip_bin`. Email addresses in `detail` are hashed too. Rows are stamped `scrubbed_at`;
  verdict, score and reasons are kept. `docs/api-v3.md`, _Privacy_.
- `licences.store_inputs` (migration `007`, default on). An account with it off has its
  classifications stored already scrubbed.
- **`POST /v3/classify/registration`** (`07` step 6), profile `registration@1`: a port of ss2
  M7. Scored on `author.email`, `client.ip` (both required) and `author.username`, plus
  `fields`, `signals.forceSpam` and `policy.countryRestriction`, `blockDataCenters` and
  `emailAllowList`. Ham ≤ 0.0, spam ≥ 2.9. A spam verdict writes a `spam` event. The response
  adds `emailAddress: { isAllowListed }`. The plugin hand-off is `docs/api-v3.md`.
  - The M7 hand-off's split is done: an allow-listed address skips the `spam` email rules but
    not the `validity` rule (`dotted-local-part-edge`). So `a.b.@example.ac.uk` is now spam
    (3.0) where M7 said ham (E23).
  - Login-field rules are their own `username` check (`author.username` reason). The total is
    as M7's.
- **`pattern_rules`** (migration `008`), with `pattern_targets` and `pattern_purposes`, seeded
  with M7's 21 rules (patterns, scores and examples byte-identical to ss2's). It is reloaded
  every 23 minutes as the `pattern-rules` lookup. `ss3 pattern-rule` lists, shows, tests,
  adds, re-scores, enables and disables them. `add` refuses a rule that doesn't compile or
  fails its own examples.
- **Blocked email addresses** (`08-blocked-emails-plan.md`). `blocked_emails` (migration `009`)
  is an operator list of addresses. Each one found in a v3 request's author, fields or body
  adds its score once (default 10), under the new reason `email.blocked`. This applies to
  `contact-message`, `comment`, `forum-post` and `registration`. The legacy `POST /message`
  is unchanged.
  - Addresses are normalised on both sides: lower-cased, `googlemail.com` read as `gmail.com`,
    Gmail dots and `+tags` dropped, and `+tags` dropped for providers that support them.
  - The list is reloaded every 24 minutes as the `blocked-emails` lookup. The registration
    email allow-list doesn't suppress it.
  - `ss3 blocked-email` adds, lists, shows, tests, re-scores and removes entries. Rows don't
    expire.

### Changed

- Every v3 classify route leaves out of the stored request any key containing `pass`, at any
  depth, with a note (`07` C8). Scores on the existing kinds are unchanged; `registration`
  doesn't score such keys either.
- **Dependencies (development):** `typescript-eslint` 8.72.2 and `supertest` 7.3.2 (with
  `superagent` 10.4.2). Every new version, transitive ones included, is at least a week old.
  `eslint` 10.15.0, `prettier` 3.10.1 and `@fastify/formbody` 9.0.2 (runtime) wait until they
  are. Majors not taken: `dotenv` 18, `typescript` 7, `@types/node` 26. `npm audit --omit=dev`
  is clean.

  Still outstanding, dev only: `deepmerge` (GHSA-gcqx-w48m-w2h4, via `jest-config`) has no
  fixed release.

Legacy scores are unchanged (snapshot byte-identical, 1,672 rows), and so are scores on the
existing v3 kinds while `blocked_emails` is empty (differential clean, 1,672/1,672).

## [3.9.0] - 2026-11-15

**Deploy:** no migration; `npm ci`, build, reload. `npm audit --omit=dev` is clean. Legacy and
v3 scores are unchanged.

### Changed

- **`@headwall/trusted-network-providers` 3.4.0** (from 3.3.1): fixes from a code review of the
  library.
  - Lookups: a cache entry expiring mid-lookup can no longer report an unknown address as
    trusted. IPv4-mapped IPv6 (`::ffff:1.1.1.1`) and alternative IPv6 spellings now get the
    same verdict as the canonical address.
  - Reloads: a failed reload keeps the previous data instead of emptying or half-updating a
    provider. The bundled asset checksums are enforced.
  - SPF-based providers (Google Workspace, Mailgun) now report `error` when an include fails to
    resolve, rather than a silent partial success. Their previous data stays in use.
  - The Private provider now includes `::1`.

  The Headwall Hosting provider still registers under the stricter `addProvider()`. No payload
  in the corpus changes: the legacy snapshot is byte-identical under 3.3.1 and 3.4.0 (1,672
  rows), and the v3 differential is clean. It is Headwall's own package, so it is exempt from
  the week-old rule.
- **`./bin/ss3` runs the CLI under the tsx loader** (`node --import tsx`) instead of through
  `npx`, so the `npm notice run …` lines no longer print.

### Fixed

- `06-provisioning-plan.md` gave the log command as `ss3 provisioning log`; it is
  `ss3 provisioner log`.

## [3.8.0] - 2026-11-14

**Deploy:** no migration; `npm ci`, build, reload. `npm audit --omit=dev` is clean. Legacy and
v3 scores are unchanged.

### Changed

- **`server.name` in `GET /v3/capabilities` is now `SpamShield`**, the brand spelling, rather
  than `Spam Shield`. An operator can override it with the new `SERVER_NAME` setting (empty
  means the default). Legacy responses are unchanged.
- **`@headwall/trusted-network-providers` 3.3.1** (from 3.3.0): the monthly refresh of bundled
  bot ranges (Facebook, Bingbot, ChatGPT-User, bunny.net). Data only. No payload in the corpus
  falls in a changed range: the legacy snapshot is byte-identical (1,672 rows) and the v3
  differential is clean. It is Headwall's own package, so it is exempt from the week-old rule.
- **Dependencies:**
  - Runtime: `commander` 15.1.0.
  - Development: `overrides` pin `glob` ^14.0.4 and `minimatch` ^11.0.5 under jest, eslint and
    typescript-eslint. This clears GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249: 27 advisories
    become 6 low.

  Every new version, including transitive ones, is at least a week old
  (`--before=2026-11-07T06:41Z`). `supertest` 7.3.2, `typescript-eslint` 8.72.2, `eslint`
  10.15.0 and `prettier` 3.10.1 wait until they are. `npm audit --omit=dev` is clean.

  Still outstanding, dev only: `deepmerge` (GHSA-gcqx-w48m-w2h4, via `jest-config`) has no
  fixed release.

## [3.7.0] - 2026-11-10

Requested by the `spamshield-wp` plugin.
Everything is additive, and legacy responses are unchanged. **Deploy:** no migration; `npm ci`, build,
reload. `npm audit --omit=dev` is clean.

### Added

- **`reason` on `401 invalid-credentials`:** `malformed`, `legacy-key`, `unknown`, `revoked`
  or `account-inactive`, always with a `detail` in English. A plugin can then tell the site
  owner what to fix. Telling revoked and inactive keys apart from unknown ones takes one more
  query, and only when a key is refused.
- **`caller.reason` on `GET /v3/account`:** why the request was or wasn't attributed to a site
  (`attributed`, `pinned`, `pin-missing`, `no-caller`, `not-a-domain`, `not-registered`,
  `site-limit`, `owned-elsewhere`, `not-checked`). Attribution now tells a missing `X-Caller`
  apart from one that isn't a domain.

### Changed

- **`GET /v3/capabilities` is `Cache-Control: public, max-age=3600`**, not `no-store`. It changes
  only on a reload.

## [3.6.1] - 2026-11-10

Dependency updates only. No vulnerabilities outside dev; legacy and v3 scores are unchanged.

### Changed

- **Dependencies:**
  - Runtime: `qs` 6.17.1 clears GHSA-6pq8-jhm2-2vcw, the advisory carried since 3.3.0. Also
    `fastify` 5.12.8.
  - Development: `eslint` 10.14.0.

  Every new version, including transitive ones, is at least a week old (`--before=2026-11-03`).
  `commander` 15.1.0, `typescript-eslint` 8.72.2 and `supertest` 7.3.2 wait until they are.
  `npm audit --omit=dev` is clean.

  Dev-only advisories remain: 24 moderate and 4 low. All come from `minimatch`, `glob` and
  `deepmerge` deep in the `jest`, `eslint` and `typescript-eslint` toolchains. There is no
  in-range fix yet; npm's only suggestion is to downgrade those tools by a major version.

## [3.6.0] - 2026-11-10

Three more v3 kinds, on a shared framework. Legacy responses and scores are unchanged.
**Deploy:** run `ss3 db migrate` (006) before the reload; the server refuses to start without it.

### Added

- **`POST /v3/classify/comment`** and **`POST /v3/classify/forum-post`** (scope `classify`,
  metered). Both score by the contact-message rules: as plain text, each matches legacy
  `POST /message` on all 1,672 captured payloads. On top of that:
  - `content.format`: `html` and `markdown` (and `bbcode` for forum posts) are reduced to
    text, and every link target is scored, including `href`s whose target isn't in the text;
  - `author.url` and a forum post's `content.title` are scored with the fields;
  - `policy.allowLinks`: a link to an unlisted host in the body costs nothing. Known spam
    hosts, likely shorteners and links in the fields still score;
  - `context` (post, parent, forum, thread) and the signals `isLoggedIn`,
    `priorApprovedCount`, `accountAgeDays` and `secondsToSubmit` are stored, not scored yet.
- **`POST /v3/classify/ip`** (scope `classify`, metered per distinct address): one address, or
  up to 100 in `ips`. It answers a verdict from the reputation, with category reasons and the
  IP profile. Hard-blocked is always spam; trusted and allow-listed are otherwise ham. Nothing
  is stored. `Cache-Control: private, max-age=300`. A batch with more distinct addresses than
  the calls left today is refused with `429` before any lookup.
- **Every /v3 route is pinned in `V3_ROUTE_ACCESS`**, and a test now fails when a registered
  route is missing from it. The new routes are tested refusing no key, a legacy key, a key
  without `classify` and an exhausted quota.
- **Migration `006`:** `api_call_types` rows `classify-comment` and `classify-forum-post`.
  The server now refuses to start when any call type it meters against has no row.
- **`tools/parity/snapshot-legacy-message.ts`:** every payload's legacy result as JSON lines,
  to `diff` before and after a change to a legacy classifier. The v3 differential now also
  checks `comment` and `forum-post` against legacy.

### Changed

- **The classify routes share one framework** (`07-classifiers-plan.md` §2). A kind supplies a
  schema and a classifier; the route does metering, storage, the spam event and the envelope.
  Ignored-key notes are now worked out from each kind's schema.
- **The URL scanner matches the body and the fields separately**, so `allowLinks` can waive
  body links only. The matches and their order are unchanged, and the legacy snapshot is
  byte-identical before and after.

## [3.5.0] - 2026-11-09

The first v3 classify route, and public DNS resolvers are trusted. Legacy scores are unchanged
except for messages sent from those resolvers' addresses.

### Added

- **`POST /v3/classify/contact-message`** (scope `classify`, metered). It maps the v3 request
  onto the legacy pipeline unchanged and answers with the v3 envelope:
  - `verdict` (`ham`, `neutral` or `spam`), `score`, `thresholds` and category-only `reasons`,
    whose scores add up to `score`. A negative reason is worded as clean ("Contains no
    phrases common in spam"), never with the spam wording;
  - `engine.profile` `contact-message@1`, and a ULID `id`;
  - `client`, the IP profile, with `isOk` false for a bad network;
  - `notes`, naming each key in the request that was ignored.

  `author` and `content.subject` are scored with the fields, and `signals.forceSpam` replaces
  the hints field. A spam verdict writes a `spam` event, but never for a private, loopback,
  reserved or trusted-provider address. Listed in `capabilities`, with its schema at
  `GET /v3/kinds/contact-message`.

- **Migration `005`:** `object_kinds`, `verdicts` and `classifications`. Each v3 classification
  is stored with its request and rule-level detail. There is no scrub yet.
- **A /v3 validator** (Ajv, now a direct dependency at the version Fastify already used). It
  lists every error and coerces no types. Only the classify route uses it so far.
- **`tools/parity/diff-v3-contact-message.ts`:** each captured payload goes through both routes
  in-process, against the configured database, with no writes. On 8 November 2026 all 1,672
  payloads matched legacy on score, verdict and per-category totals, both with fields passed
  through and with name and email moved into `author`.
- `503 kind-disabled` for a kind switched off with `DISABLED_KINDS`.

### Changed

- **v3 accepts only `ss_` keys.** A 32-character legacy key now works only on the legacy
  routes. v3 answers it `401 invalid-credentials`, with a `detail` saying why. Keys minted with
  `--legacy`, or with `legacy: true` through provisioning, are legacy-only.
- **`@headwall/trusted-network-providers` 3.3.0** (from 3.2.3). Cloudflare DNS (`1.1.1.1`),
  OpenDNS and Quad9 are new trusted providers, and Google's IPv6 resolvers join Google
  Services. These addresses now score as trusted (reputation 1.0, always allowed), v3 writes
  no spam events for them, and `ss3 blocklist create` leaves them out of the list and clears
  their `ip_log` history on its next run.
  It is Headwall's own package, so it is exempt from the week-old rule.

## [3.4.0] - 2026-11-08

Provisioning for a shop that sells accounts. Legacy responses and scores are unchanged.

### Added

- **Provisioning** (migration `004`), so a shop such as
  `spamshield.cloud` can sell accounts without an admin key:
  - `/v3/provisioning/*` routes to create accounts on a plan, put them on hold, and mint,
    restrict and revoke their keys, behind a new `provision` scope held alone;
  - a provisioner sees only its own accounts, can't set quotas, flags or scopes, is capped per
    UTC day, and every action is written to `provisioning_log`;
  - a `plans` table, seeded with Freelancer (50 calls a day, 20 sites, 20 keys), Agency (250,
    100, 100) and custom (set per account from the CLI). The operator changes the figures with
    `ss3 plans update`;
  - `ss3 provisioner`, `ss3 plans`, `ss3 api-key networks`, and `--plan` / `--max-keys` on
    `ss3 accounts`.
- **Allowed networks per key**, checked on legacy and v3. A key with none works from anywhere.
- New settings: `TRUSTED_PROXIES`, `CLIENT_IP_HEADER` and the three `PROVISIONING_MAX_*` caps.

### Changed

- **`is_paused` and `is_blocked` now act.** An account on hold or blocked has its keys
  refused: v3 answers `403 account-on-hold` or `403 account-blocked`, and legacy answers as for
  an unknown key. No account on the dev copy of production has either set; check production
  with `ss3 accounts list` before deploying.

## [3.3.0] - 2026-10-31

The first `/v3` release. Legacy routes, responses and scores are unchanged.

### Added

- **`ss3 db baseline`** adopts a raw ss2 database clone, so `ss3 db migrate` can manage it
  (M13). Production was baselined on 31 October.
- **`/v3` foundation (M14):**
  - routes `GET /v3/ping`, `/v3/capabilities`, `/v3/kinds/{kind}` and `/v3/account`;
  - `Authorization: Bearer` keys with per-key scopes;
  - RFC 9457 problem responses;
  - `RateLimit-*` headers and a `429` when the daily quota runs out.

  `docs/api-v3.md` documents it. New settings: `INSTANCE_NAME`, `KEY_SIGNUP_URL`,
  `DISABLED_KINDS`.

- **Hashed API keys** (migration `002`). Only a SHA-256 hash and a masked hint are stored. New
  keys are `ss_` followed by 40 characters and work on v3 only, unless `ss3 api-key create
--legacy` is used. `ss3 api-key scopes` and `ss3 api-key rehash` are new.
- **Accounts and sites** (M15, migration `003`):
  - Licences gain account details: email, name, reporting settings, a site limit, and
    created and last-seen times.
  - A new `sites` table, with keys that can be pinned to a site (`ss3 api-key create --site`,
    `ss3 api-key pin`).
  - Every request with a valid key is attributed to a site from its pin or `X-Caller`. This is
    recorded for reporting only, and never changes a response.
  - New commands: `ss3 accounts create|list|show|update` and
    `ss3 sites list|import|assign|update`.
  - New setting `SITE_AUTO_REGISTER` (default `false`).
  - `docs/accounts-sites-and-keys.md` explains how accounts, keys and sites fit together.

### Changed

- Development diagnostics show the API key as its masked hint, never in full.
- **Dependencies:**
  - Runtime: `@fastify/formbody` 9.0.1, `ipaddr.js` 2.5.0, `mysql2` 3.24.6.
  - Development: `eslint` 10.13.0, `typescript-eslint` 8.72.0, `jest` 30.5.2, `ts-jest`
    29.4.15, `prettier` 3.9.10, `tsx` 4.23.15, `supertest` 7.3.1, `@types/node` 22.20.5.

  Every new package version, including transitive ones, is at least a week old. `qs` stays at
  6.16.0 for now: its fix (GHSA-6pq8-jhm2-2vcw) is in `qs.stringify`, which this code never
  calls, and the fixed releases are only days old.

## [3.2.0] - 2026-10-27

### Added

- **`ss3 allow-list`** — view and prune the IP always-allow list from the CLI: `show <ip>` (which
  group(s) an address is in, per licence), `groups` (each group with its address count),
  `remove <ip>` and `remove-group <group>`. Every subcommand takes `--licence <id>`; without it,
  a removal that would touch more than one licence is refused. Group names match as stored, so
  legacy unsanitised names such as `Blundell Harling Email` can still be removed. Removals take
  effect on the next reputation lookup.

## [3.1.1] - 2026-10-26

### Changed

- **`@headwall/trusted-network-providers` 3.2.1 → 3.2.3.** IP-range data only, no code change:
  monthly refreshes of FacebookBot, Google user-triggered fetchers, BunnyNet and the AI crawlers
  (GPTBot withdrew three `/24`s, ChatGPT-User widened `9.129.0.0/17` to `/16`, Applebot dropped
  nine `/24`s). On the local snapshot, `blocklist create --dry-run` produced an identical file
  (555,120 addresses) and identical "Not blocking" counts before and after.

## [3.1.0] - 2026-10-26

### Added

- **Datacenter ASN generator** (`npm run build:datacenter-asns`, merge logic in
  `src/lookups/datacenter-asns-sources.ts`, tested). It previously existed only in spamshield2.
  `tools/` is linted, formatted and type-checked with the rest. See `docs/rule-lookups.md` §8.

### Fixed

- **`isDataCenter` was false for Flyservers (AS48721)**. Neither public ASN
  list carries it, so it is now in the embedded core list. `isDataCenter` is reported metadata; no
  score moves.

### Changed

- **Datacenter ASN list regenerated: 904 → 948 ASNs**, none removed. The extra 44 are what the two
  public lists added since June, including Flyservers' second ASN, AS209588.

## [3.0.1] - 2026-10-26

### Security

- **`npm audit` clean (was 5: 1 critical, 3 high, 1 low).** Fastify 5.12.5 → 5.12.7 (header-schema
  validation bypass), `fast-uri` 3.1.6 → 3.1.9 and 4.1.3 → 4.2.3, plus dev-only `handlebars`
  (critical, via `ts-jest`) and `brace-expansion`. Fastify's diff was read in full: the advisory
  fix is in header schemas, which no ss3 route defines, and `fast-uri` is reached only through
  route schemas, of which there are none.
- ⚠ **One behaviour change, towards spamshield2:** 5.12.5 answered a POST carrying a `Content-Type`
  but no body with a 400; 5.12.7 lets it through. `POST /message` with an empty body is now scored
  as an empty message, which is what spamshield2 (Express) has always done.

### Removed

- **`zod`** — declared but never imported, and carrying a high-severity advisory.

### Changed

- **`ipaddr.js` is now a declared dependency** (pinned at the 2.4.0 already in the tree). Eight
  files import it; it previously arrived only through Fastify and the trusted-providers library.
- Fastify's floor raised to `^5.12.7`, so a fresh install cannot resolve a vulnerable version.

## [3.0.0] - 2026-10-26

The cutover release: SpamShield 3 replaces SpamShield 2 at `https://api.spamshield.cloud`, and
takes over the exported IP blocklist. The version continues from SpamShield 2's 2.x line.

The port became a working service. Every classifier, the reputation engine and the whole HTTP
surface are now in place, and the API has been verified request-for-request against spamshield2's
own running service over 1,498 real production submissions — re-run on 8 September 2026 against
spamshield2 `2.28.0` over a real socket, with the Headwall custom provider loaded on both sides,
and green on every check.

### Added

- **The exported IP blocklist (M12)** — `ss3 blocklist import`, `create` and `update`, `ss3 db
clean`, and the cron wrapper `bin/update-blocklist.sh`, ported from spamshield2's CLI. Diffed
  against spamshield2 on a production snapshot: a byte-identical file in both AI-crawler switch
  positions, and an identical `imported_blocklist`. Uses the API's own trusted-provider setup, now
  shared in `reputation/configured-providers.ts`. New settings `BLOCKLIST_DIR`, `RBL_SIDELOAD_FILE`
  and `RETAIN_*_DAYS`; `BACKUP_DIR` moved into `config.ts`. See `docs/blocklist.md`.
  **One deliberate difference:** always-allowed addresses are never exported. spamshield2's
  exemption could never fire, which left two admin-allowed addresses in the published list.
  URLhaus is dropped from the sources: its feed returns HTTP 410.
- **Message review in the CLI** — `ss3 messages review` replaces SpamShield 2's
  message-admin page. It walks the newest `recent_messages` rows
  under score 20 and, per message, adds a host to `bad_web_hosts` (picked from the email and URL
  domains it found), adds or re-scores a bad phrase, sets spam (6 `ip_log` spam events, as the old
  page did), resets the sender's reputation, or dismisses it. Dismissals are kept in
  `var/message-review.json`. Also `messages list` / `show` / `dismiss`, plus standalone
  `bad-web-host` and `bad-phrase` commands. A host typed with a leading dot is rejected, because
  the partial-match quirk would make that rule never match.
- **The `message-checker` pipeline (M8, part 3)** — registration order, the `Promise.all` fan-out,
  3 dp double rounding, thresholds and the verdict. Three entry points (`checkMessage`,
  `scoreMessage`, `aggregate`) because the corpus can only drive each layer to a different depth.
  Verified against the corpus oracle **1,461/1,461** on the aggregate and **1,427/1,427** end to
  end, then against ss2's own `message-checker.js` over the live harvest: **16,478/16,478**
  per-classifier results and 1,498/1,498 on key order, total, verdict and notes.
- **`sender-ip-reputation` (M8, part 4)** — the eleventh and last classifier, and the heaviest in
  the system (20 heavy spammer, 3.2 spammer, 100 blocked country, 50 low-reputation cutoff). It is
  the only classifier that writes back to the message, and the enriched sender is returned to the
  caller.
- **The IP-reputation engine (M9)** — the UNION aggregate, GeoIP/ASN enrichment, the counter→flag
  thresholds and band ladder, `logIpEvent`, always-allow and reset. Verified **1,500/1,500** plus
  **40/40** on the bad-network branch against ss2's own controller, sampled stratified by event
  profile so the long tail of single-event addresses could not drown the interesting branches.
- **`EXCLUDE_AI_CRAWLERS_FROM_TRUSTED`** (`.env`, default off) — withdraws trusted status from
  the AI crawlers: Applebot, ChatGPT-User, GPTBot, OAI-SearchBot. It does not mark those networks
  as bad; it withdraws a privilege, so they are scored on their own recorded behaviour. Accepts
  spamshield2's spellings (`1`/`true`/`yes`/`on`), so a line copied from its `.env` means the same
  thing here.

  Unlike spamshield2, which names the four providers in its own `config.js`, ss3 asks the provider
  library for the `ai-crawler` **category** — added upstream in
  `@headwall/trusted-network-providers` 2.4.0 for this purpose. A crawler added to that category
  later is covered here automatically, where a hand-maintained list of names would silently keep
  trusting it.

  **Both ways of getting it wrong are fatal at boot rather than silent:** a provider library too
  old to know about categories, and a category that matches no providers. An exclusion that
  quietly does nothing is indistinguishable from success at every later layer — the mirror image
  of the empty-provider-list bug the HTTP differential caught.

- **Licence and API-key CLI (M1)** — `ss3 licence create|list` and `ss3 api-key
create|list|revoke`. Both tables shipped empty, so nothing could authenticate until this existed.
- **The HTTP surface (M10)** — all nineteen routes: the message scorer, the IP-reputation and
  always-allow routes, the lookup and status GETs, licence auth and quota metering. Bodies are
  accepted as JSON **or** `application/x-www-form-urlencoded`, with nested parsing, because that is
  what the WordPress plugin actually sends.
- **Explicit per-route auth tiers.** spamshield2 encodes authorisation in the line ordering of
  `app.js` — four gate middlewares, each route inheriting whatever appears above it. ss3 states
  each route's tier at the route, and a test pins the whole mapping, so moving a route can no
  longer silently change who may call it.
- **The trusted-network provider registry** — loads the built-in providers, refreshes them daily,
  and **throws if the list is empty**. Also ports spamshield2's custom Headwall Hosting provider,
  which is credential-gated on `HEADWALL_API_URL` / `HEADWALL_API_KEY`.
- **ss2 v2.27.0's sender metadata** — `isDataCenter`, `isAlwaysAllowed`, `isHardBlocked`,
  `isBadNetwork`, `trustedSource`, `asn`, `asnOrg` and a nested `reputation` block on
  `message.sender`. Additive reporting: no score moves, and `reputation: null` means _not assessed_,
  deliberately distinct from an assessed-and-clean `1.0`.
- **An audit trail for `POST /ip/:ip/reset`.** The reset is global and irreversible (`ip_log` has no
  licence column, by design), and previously left no trace at all. It now records the address,
  licence, caller and row count.
- **A landing page at `GET /` for browsers**, with a live
  database status and links to `https://spamshield.cloud/` and the health check. Only requests whose
  `Accept` header ranks HTML above JSON get it — the same rule as spamshield2 — so API clients,
  uptime monitors and a bare `curl` still receive the JSON banner. The logo (`assets/`) and the
  brand fonts (Inter, JetBrains Mono; SIL OFL, licences alongside) are served
  from memory at fixed paths under `/images/` and `/fonts/`, so the page makes no third-party
  request.
- **`ecosystem.config.example.cjs`** — a PM2 config running `dist/server.js` as four cluster
  workers, with a `listen_timeout` long enough for a full boot so `pm2 reload` rolls through them
  one at a time. Verified under PM2 7.0.4: the ESM build starts in cluster mode, each worker gets its
  own `NODE_APP_INSTANCE`, and 650 requests during a reload all answered 200. The per-host copy,
  `ecosystem.config.cjs`, is gitignored.

### Fixed

- **`npm run build` nested `src/data` inside the previous build's copy.** `cp -R src/data dist/data`
  copies _into_ `dist/data` when it already exists, so every rebuild after the first left
  `dist/data` holding stale files and put the new ones in `dist/data/data`. It now clears the
  directory first.
- **The trusted-provider list was never populated.** `getTrustedProvider()` was wired in but
  `loadDefaultProviders()` was never called, so it returned `null` for every address on earth. The
  call existed and its answer was entirely ordinary, so nothing caught it — not unit tests, not the
  corpus replay, and not the reputation differential, which scored 1,500/1,500 against an oracle
  that was itself reading a populated list. Only running both services against the same 1,498 real
  requests exposed it. It changed no verdict in the rows that exposed it, which is exactly why it
  nearly shipped: `trustedSource` overwrites the score with 1.0 and outranks even a bad-network
  match, so a trusted crawler carrying any logged history would have been charged +50. Googlebot,
  Bingbot, Stripe's webhooks and Outlook are all on that list.
- **Third prototype-key bug**, in the pipeline's field coercion. On a plain object
  `coerced['__proto__'] = value` hits the inherited setter, which ignores a string, so no own
  property is ever created and a form field literally named `__proto__` vanishes from the scored
  set. A null-prototype accumulator fixes it. Unlike the first two this was a genuine parity
  divergence — a field ss2 scores that ss3 would never have seen.
- **Selective IP reset no longer reports success for a no-op.** spamshield2's per-event `DELETE` is
  commented out, so it answers `200 OK` and deletes nothing; its own API reference documents the
  endpoint as unimplemented. ss3 answers `400` instead. The effect is unchanged — neither deletes
  anything — but the API stops claiming otherwise. Implementing it properly was rejected
  deliberately: deleting per-event rows would move reputation for real addresses in a way ss2 never
  did, which belongs behind the parity gate rather than in a route.
- **Security advisories cleared** — `find-my-way`, `fast-uri`, `brace-expansion` and `js-yaml`
  updated to patched versions. Two of the four sat in Fastify's own request path.
- **Four more advisories cleared (22 September 2026)** — Fastify 5.10.0 → 5.12.5 and `qs` 6.15.3 →
  6.16.0, both in the request path (`qs` parses every form-encoded body), plus the dev-only
  `browserslist` and `baseline-browser-mapping`. The minimum versions in `package.json` are raised
  to match. Because two of these sit in the request path, the HTTP differential was re-run against
  spamshield2 `2.29.0` in both positions of the AI-crawler switch: every check passed both times.

### Changed

- **`@headwall/trusted-network-providers` 2.3.0 → 3.2.1.** No spamshield3 code changed — the
  category API the AI-crawler switch depends on arrived unchanged — but the trusted set itself
  moved, and spamshield2 is deployed on the same version:
  - **Google Workspace had been resolving to zero ranges.** The SPF analyser read IPs only from
    `include:` targets, and Google had flattened `_spf.google.com` to inline `ip4:`/`ip6:`
    directives, so the provider held nothing while still reporting `ready`. Every Google Workspace
    address was untrusted.
  - Nested SPF includes are now followed to the bottom (Mailgun: 11 of 22 ranges before, 22 now).
  - Mailgun is registered by default, Seobility and GTmetrix are not; the default set goes 26 → 27.
  - Node floor `>=22`, which spamshield3 already declared.

  Re-verified with the HTTP differential against spamshield2 on the same version, in **both**
  positions of `EXCLUDE_AI_CRAWLERS_FROM_TRUSTED` — 1498/1498 and 16478/16478 per-classifier on
  each run.

- `@headwall/trusted-network-providers` 2.2.1 → 2.3.0, adding Applebot, ChatGPT-User, GPTBot and
  OAI-SearchBot. Checked against the live harvest before taking it: none of the four match any of
  the 919 sender addresses, so the upgrade changes no answer on real traffic.
- **A non-finite guard on every classifier score.** spamshield2 has none, and `NaN` fails _both_
  threshold comparisons — so a single `NaN` anywhere silently produced a Neutral verdict and the
  message was delivered. That is what turned both prototype-key bugs into scoring bypasses rather
  than crashes. Never triggered across 1,427 replayed production rows, which is what makes it a
  safety net rather than a behaviour change.
- **A non-string `message` is rejected with a 400** by the route rather than being coerced. ss2
  guards only against `undefined`, so `message: null` reaches its tokeniser and throws — a 500 for
  what is plainly a bad request.
- The server refuses to start while any classifier is still a placeholder. A placeholder does not
  fail; it under-scores, silently, on exactly the traffic that matters most.

### Known limitations

- **Quota counting is off by a day for one hour.** The daily key is the UTC date, but
  `api_call_log.call_date` is derived in the database session's timezone, so between 00:00 and 01:00
  local the subquery counts the previous day. spamshield2 has the identical mismatch, so this is
  faithful rather than regressed; it is recorded for the post-parity pass.
- `recent_messages.result` is a `varchar(128)` holding serialised JSON that currently runs to ~110
  characters. It fits, with very little headroom.
- API keys are stored in plaintext, because the auth query looks them up by equality. Hashing them
  is a coordinated change to that query plus a migration for the live keys.
- **The exported IP blocklist is not implemented.** spamshield2 builds it from its CLI on cron
  (`blocklist import`, which writes `imported_blocklist`, and `blocklist create`). spamshield3
  carries the thresholds and the table but neither builds the blocklist nor reads
  `imported_blocklist` while scoring. **Deferred by decision (8 September 2026):** the `ss3` CLI
  should grow the same commands eventually, but it ranks below getting the API into real use, so
  spamshield2's CLI keeps blocklist duty for now.
- **Three `npm audit` advisories are outstanding** (0 as of 29 August; these were published in the
  interval). `qs` (moderate ×2) is in the request path — `app.ts` parses form-encoded bodies with
  it — and `fastify` ≤ 5.12.0 carries two moderates, of which the `trustProxy` X-Forwarded
  spoofing one does not apply because spamshield3 never sets `trustProxy`. `browserslist` (high) is
  dev-only. Not fixed yet: `npm audit fix` moves Fastify and `qs` inside the request path, which
  obliges another HTTP differential run, so it belongs in its own change.

### Planned

- The M3 harness runner — **parity green is the `0.2.0` gate**
- Rule-management CLI commands
- Blocklist import/create in the `ss3` CLI, matching spamshield2's (deferred, see limitations)
- Cutover: deployment, functional testing, and a rehearsed rollback to spamshield2

---

## [0.1.1] - 2026-07-21

The scoring engine starts to exist: the rules now load into memory, and the first five
classifiers reproduce ss2's real recorded output. Still no end-to-end scoring — the pipeline
and the remaining classifiers are M8 part 2.

### Added

- **Rule-matching classifiers (M8, part 1)** — `word-scanner`, `phrase-scanner`,
  `opening-phrase-scanner`, `whole-message-checker` and `bad-fields` ported to
  `src/scoring/classifiers/`, with their lookups injected so each is testable against hand-built
  rules. Replayed against the parity corpus — ss2's real recorded output for 1,461 production
  submissions — at **7,300/7,305 exact**. The five residuals are all rules added to `bad_phrases`
  _after_ the message was scored (the five newest rows in the table), proven by the timeline; the
  port matches.
- **Lookups & staggered reload (M6)** — the twelve in-RAM rule lookups rebuilt on knex in
  `src/lookups/`, with their contracts in `src/scoring/lookups.ts` so classifiers depend on
  interfaces rather than on a database. Reloads are staggered over 11–22 minutes via node-cron and
  swap the store atomically instead of emptying it in place. Verified by loading ss2's own lookup
  modules against the same database and comparing everything: 14/14 stores and 8,115/8,115 getter
  calls identical. Adds `ss3 lookups load` / `ss3 lookups show`, and `GET /health/lookups`.
- **Per-worker reload offsets** — each PM2 worker offsets its reload schedule by
  `NODE_APP_INSTANCE × 10` seconds, so a cluster no longer stalls in unison on cron's wall-clock
  boundaries. This protects the event loop (reloading the largest lookup is ~9.5 ms of synchronous
  re-tokenising), not the database, whose load is negligible either way.
- **`docs/rule-lookups.md`** — stable reference documentation for how rule lists are held in
  process memory, canonicalised at load time, and refreshed on staggered timers, with the
  measurements behind the design and the preserved ss2 quirks.
- **Cold-start fix (§9.3)** — the rules are now loaded _before_ the server binds a port, and a
  failure to load is fatal. ss2 populated its lookups only on the first timer tick, so it scored
  every message against an empty rule set for 11–22 minutes after each restart.
- **Tokeniser (M7)** — the canonicalisation step both messages and rules pass through, ported to
  `src/scoring/tokeniser.ts` with the salutation lookup injected so the scoring core stays pure.
  Verified by running ss2's own tokeniser alongside the port over 1,490 inputs and comparing every
  returned field: all identical. The synthetic edge cases are frozen as regression pins.

### Security

- **Prototype-key scoring bypass closed.** Rule stores were plain objects tested with
  `typeof map[key] !== 'undefined'`, so `Object.prototype` members read as rules: the word scanner
  accepted `constructor` as a bad word and the bad-field checker accepted any field valued
  `toString`, producing a NaN total. Since `NaN` is neither above the spam threshold nor below the
  ham one, the message was classified Neutral with every classifier's contribution annihilated — a
  trivial, reliable bypass via a single hidden form field. Every rule store now has a null
  prototype. Parity-neutral: no corpus row triggers it and the ss2 lookup differential is unchanged.

  ⚠ **spamshield2 is deliberately not patched** — it is being retired (decision, 21 July 2026), so
  the exposure is live there until it is switched off.

### Known limitations

- **The parity corpus is only an oracle for rules that existed when each message was scored.**
  Rules added mid-window make ss3 find matches ss2's record does not contain — five such cases in
  `bad_phrases` today. The rule tables have no `added_when` column (except `bad_web_hosts`), so
  vintage cannot be reconstructed; the M3 harness must report these rows separately rather than
  failing them.

---

## [0.1.0] - 2026-07-20

First working slice of the port: the schema, the real rule data, the scoring constants,
and the tooling to prove all of it. No scoring code yet.

### Added

- **Parity corpus export** — `ss3 parity export` / `ss3 parity info` snapshot ss2's
  `recent_messages` into a frozen JSON fixture (1,461 rows) for the M3 harness to replay
  against, with per-row notes on what can and cannot be recomputed.
- **Database schema (M4)** — migration `001` ports all 20 ss2 tables, plus
  `ss3 db migrate` / `rollback` / `status` and `ss3 db import-ss2-rules`, which copies the
  12 rule tables (6,051 rows) and nothing else. Verified byte-identical to ss2 by per-table
  content MD5.
- **Typed scoring config (M5)** — every `config.js` constant ported byte-for-byte into
  `src/scoring/config.ts`, kept separate from the environment config so the scoring core
  stays pure.
- **Dev tooling (M2)** — Prettier, type-aware ESLint, Jest on the ESM path, and a
  `validate` script. 31 tests.

### Changed

- **§9.1** — `ip_log` keeps ss2's five `is_*` flag columns rather than an ENUM, so the
  reputation aggregate stays a verbatim lift. No SQL ENUMs are used in this project.
- **§9.2** — the reputation weights (`0.11/0.12/0.13/0.14/1.0`) and `0.95` base score were
  hardcoded inline in ss2's controller; they are now typed config.
- **§9.4** — schema cleanups: dropped `ip_log.failed_logins` and `is_crawler`, dropped the
  redundant `ip_log` index, and `event_date`/`call_date` are now real `DATE` columns
  _generated_ from their timestamps, so they cannot drift the way ss2's column-default could.

### Fixed

- **Rule scores would have silently lost precision.** knex's `.float()` renders as
  `float(8,2)` in MySQL — a fixed two-decimal column — where ss2 declares a bare `FLOAT`.
  Every current rule score fits in two decimals, so this would have stayed invisible until
  a rule scored e.g. `1.125` made parity drift for no visible reason. Score columns now use
  `specificType`, and a test fails the build if `.float(` or an `ENUM(` reappears in a migration.

### Security

- The parity corpus no longer carries sender IP addresses. Only the reputation classifier
  ever read them, and that classifier is injected during replay, so the fixture was holding
  personal data nothing consumes. A test asserts they stay out. The fixture remains
  gitignored and is deleted once parity is green.

---

## [0.0.1] - 2026-07-19

### Added

- Project scaffold (M0) — Fastify + TypeScript + knex shell, strict ESM (NodeNext), typed
  environment config, shared knex instance, health routes, graceful shutdown.
- `ss3` admin CLI foundations (M1) — `db query` / `backup` / `restore` / `list` / `shell`.
