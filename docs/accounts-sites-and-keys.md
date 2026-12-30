# Accounts, sites and API keys

How an instance knows who is calling and which website a call is for. This describes the
schema and behaviour as of migration `004`. The client-facing view is in
[api-v3.md](api-v3.md).

---

## The model

```text
account (licences row) ── on a plan, and optionally managed by a provisioner
 ├── API keys ──────────── each holds scopes, may be pinned to one site, and may be
 │                         restricted to networks
 ├── sites (domains) ───── each domain belongs to exactly one account
 └── allow-list entries ── IP addresses, grouped by a free-text group name
```

- **An account is a `licences` row.** "Licence" is the ss2 name, and the table keeps it.
  `ss3 licence` and `ss3 accounts` manage the same rows. Account ids are licence ids.
- **Quota is per account.** Every key and site on the account draws from one daily quota.
- **A site is a domain** (`example.com`), which belongs to one account. A request is
  attributed to a site for reporting. Attribution never changes a score or a response.
- **Keys authenticate. They don't identify a site** unless they are pinned to one.

---

## Accounts (`licences`)

| Column | Meaning |
|---|---|
| `id` | The account id. Licence ids carried over from ss2 keep their values. |
| `title` | A short label for lists. ss2-era rows mostly have only this. |
| `email` | Unique on the instance, nullable. The identity for reports and, later, any integration. ss2-era rows have none until it is set. |
| `name` | The person or organisation |
| `daily_call_quota` | Calls per UTC day. `ss3 accounts create` defaults it to 10,000. |
| `is_active` | 0 stops every key on the account authenticating |
| `is_admin` | Unlimited calls, and the admin-only routes (reset, bad-network listing) |
| `is_unmetered` | No quota. Calls are still logged. |
| `max_sites` | Cap on the account's sites: those registered automatically from `X-Caller`, and those a provisioner creates. Null means no cap. New accounts get 10 unless a plan sets it; existing licences have none. Fleet keys ignore it. |
| `max_keys` | Cap on active keys a provisioner may mint for the account. Null means no cap. The operator's CLI ignores it. |
| `plan_id` | The account's plan (see *Plans*). Null for accounts created before `004`, which count as custom. |
| `provisioned_by_account_id`, `external_ref` | The provisioner that manages the account, and the shop's own reference for it. Unique together. Null for accounts only the operator manages. |
| `reporting_email`, `reporting_cc`, `reporting_weekday_id` | For a weekly report, which isn't sent yet. A null weekday means no report. |
| `is_paused` | On hold, usually for billing. Its keys are refused: v3 answers `403 account-on-hold`, legacy answers as for an unknown key. A provisioner sets it. |
| `is_blocked` | Blocked by the operator. Its keys are refused (`403 account-blocked` on v3), and a provisioner can't clear it. |
| `created_at` | Set for accounts created since `003`. Null for older rows. |
| `last_seen_at` | Stamped when a key on the account is used, at most once an hour |
| `can_create_*` | ss2 permission flags. Written on create, read by nothing. |

Every legacy and v3 response reports the quota against the account: `RateLimit-*` headers
on v3, and `callsRemaining` on legacy `GET /account`. The quota resets at UTC midnight.

```bash
./bin/ss3 accounts create --email owner@example.com --name "Example Ltd" [--quota 10000] [--max-sites 5]
./bin/ss3 accounts list
./bin/ss3 accounts show owner@example.com          # details, sites and keys; by id or email
./bin/ss3 accounts update 42 --email … --max-sites none --report-weekday monday --deactivate
```

---

## API keys (`api_keys`)

| Column | Meaning |
|---|---|
| `id` | The key id, used by `ss3 api-key` commands and in logs |
| `licence_id` | The account. Deleting the account deletes its keys. |
| `site_id` | The site the key is pinned to, or null (see *Kinds of key*) |
| `key_hash` | SHA-256 of the key. Lookups use only this. |
| `key_hint` | A masked form (`ss_AbCd…wXyZ`) for lists and logs |
| `key` | The plaintext, kept only for keys created before `002`. It will be dropped. |
| `is_active` | 0 revokes the key |
| `notes` | What the key is for |
| `language` | Stored for ss2 compatibility. Ignored. |

### Formats

| Format | Example | Accepted by |
|---|---|---|
| `ss_` + 40 letters and digits | `ss_9fK2…` | v3 only (`Authorization: Bearer`) |
| 32 letters and digits (legacy) | `aB3d…` | Legacy only (`X-ApiKey` header or `apikey` body field). v3 refuses it. |

The server stores only the hash, so **a key is shown once, when it is created**. A lost key
is replaced, not recovered. New keys are `ss_` keys unless `--legacy` is given, which is
needed only for a client that still calls the legacy routes, such as the current WordPress
plugin. A site moving from the legacy plugin to the v3 one needs a new `ss_` key.

### Scopes

Each key holds a set of scopes (`api_key_scopes` → `scopes`). They gate v3 routes only;
legacy routes ignore them.

| Scope | Allows |
|---|---|
| `classify` | `POST /v3/classify/*` |
| `events` | `POST /v3/events`, which writes global IP reputation |
| `feedback` | `POST /v3/classifications/{id}/feedback` |
| `allow-list` | Account- and site-scope allow-list entries |
| `fleet` | `X-Caller` may name any site on the instance |
| `metrics` | Nothing yet. Reserved for the key's own account's totals |
| `instance-metrics` | `GET /v3/metrics` for the whole instance |
| `provision` | The `/v3/provisioning/*` routes. A key holding it may hold no other scope. |

New keys and keys from before v3 hold `classify`, `events`, `feedback` and `allow-list`.

### Allowed networks

A key may be restricted to addresses and CIDRs (`api_key_allowed_networks`). A key with none
works from anywhere, as every key did before `004`. The check runs on legacy and v3 alike: a
legacy request from elsewhere is treated as one with an unknown key, and v3 answers
`403 source-not-allowed`.

The address checked is the TCP peer's, unless the peer is one of `SS3_TRUSTED_PROXIES`, in which
case it comes from `SS3_CLIENT_IP_HEADER`. Behind Cloudflare and a local proxy, for example, those
are `127.0.0.1,::1` and `cf-connecting-ip`.

```bash
./bin/ss3 api-key networks 133 --add 203.0.113.6,2001:db8::6    # addresses become /32 and /128
./bin/ss3 api-key networks 133 --remove 203.0.113.6/32
./bin/ss3 api-key networks 133 --clear                          # anywhere again
```

### Kinds of key

The `site_id` pin and the `fleet` scope give three kinds:

| Kind | How it is set up | Site a request is attributed to |
|---|---|---|
| **Site key** | `site_id` set | Always the pinned site. `X-Caller` is ignored. |
| **Account key** | No pin, no `fleet` | The `X-Caller` domain if the account owns it. An unknown domain may be registered under the account (see below). |
| **Fleet key** | No pin, `fleet` scope | The `X-Caller` domain, whichever account owns it. An unknown domain is registered under the key's own account. |

A fleet key is for a hosting provider whose servers send requests for many clients' sites.
Its calls count against the fleet key's account quota, not the site owner's.

```bash
./bin/ss3 api-key create --licence 42 [--scopes classify,events] [--legacy] [--site example.com] [--notes …]
./bin/ss3 api-key list [--licence 42]                # hints, scopes and pins
./bin/ss3 api-key scopes 133 --add fleet --remove events
./bin/ss3 api-key pin 133 example.com                # or --clear
./bin/ss3 api-key revoke --id 133
```

---

## Sites (`sites`)

| Column | Meaning |
|---|---|
| `id` | The site id |
| `account_id` | The owner. Deleting the account deletes its sites. |
| `domain` | Unique on the instance: lower-case, without `www.`, a scheme, port or path |
| `title` | A label for reports |
| `is_dev` | A development or staging site, left out of reports |
| `created_at`, `last_seen_at` | `last_seen_at` is stamped at most once an hour |

A site with keys pinned to it can't be deleted until they are unpinned.

### How a request is attributed

On every request with a valid key, legacy or v3:

1. **A pinned key** gives its site.
2. Otherwise the `X-Caller` header is normalised to a domain. Server names (`web7`),
   IP addresses and `000-default` are not domains, so the request has no site.
3. **The account owns the domain:** that site.
4. **Another account owns it:** a fleet key gets that site. Any other key gets no site, and
   the clash is logged once per worker.
5. **No one owns it:** if `SS3_SITE_AUTO_REGISTER=true`, the site is created under the key's
   account, unless an account key's `max_sites` is reached. Otherwise the request has no
   site.

**The first owner keeps a domain.** Only the operator moves it, with `ss3 sites assign`.
`SS3_SITE_AUTO_REGISTER` defaults to `false`, so on a fresh instance sites exist only when the
operator creates them.

If attribution fails (for example, a database error), the request carries on with no site
and the error is logged.

```bash
./bin/ss3 sites list [--account 42]
./bin/ss3 sites assign example.com --account owner@example.com   # create, or move to another account
./bin/ss3 sites update staging.example.com --dev [--title …]
./bin/ss3 sites import --dry-run [--account 42] [--days 90] [--all]
```

`sites import` seeds sites from history: `X-Caller` values in `ip_log`, hosts in
`recent_messages`, and allow-list group names. A group named after a domain
(`example-co-uk` for `example.co.uk`) makes that group's licence the owner. `--account`
owns the rest.

---

## Allow-list entries (`ip_always_allow`)

Unchanged from ss2. Each entry belongs to an account and carries a free-text `group`. The
WordPress plugin uses the site's domain with dots replaced by hyphens as the group name, so
groups are an informal per-site scope. Real account and site scopes are planned.

---

## Plans (`plans`)

Migration `004` seeds three plans. The figures below are the **seeded defaults**: an instance's
own are whatever the operator has set since, so check them with `ss3 plans list`.

| Plan | Calls a day | Max sites | Max keys | A provisioner may apply it |
|---|---|---|---|---|
| `freelancer` | 50 | 20 | 20 | yes |
| `agency` | 250 | 100 | 100 | yes |
| `custom` | per account | per account | per account | no |

Applying a fixed plan copies its limits onto the account (`daily_call_quota`, `max_sites`,
`max_keys`), so the auth query reads only the account. Changing a plan re-applies it to every
account on it. A fixed-plan account's limits can't be set by hand: move it to `custom` first.

```bash
./bin/ss3 plans list
./bin/ss3 plans update agency --quota 300                         # re-applied to every agency account
./bin/ss3 accounts update 42 --plan agency
./bin/ss3 accounts update 42 --plan custom --quota 2000 --max-sites 400 --max-keys 400
```

---

## Provisioners

A provisioner is a shop that sells accounts, such as `spamshield.cloud`. It is an ordinary
account whose key holds only the `provision` scope, and it calls `/v3/provisioning/*`
(`docs/api-v3.md`). It can:

- create accounts on a fixed plan, and change their email, name and plan
- put them on hold and make them active again
- mint, re-label, restrict and revoke their keys, within `max_keys` and `max_sites`

It sees only accounts it created or was given with `ss3 provisioner adopt`. It can't set a
quota, admin, unmetered, active or blocked flag, or any scope beyond the standard four, and it
can't change a custom account's plan. Each day it is capped at `SS3_PROVISIONING_MAX_ACCOUNTS_PER_DAY`
new accounts, `SS3_PROVISIONING_MAX_CHANGES_PER_DAY` changes and `SS3_PROVISIONING_MAX_KEYS_PER_DAY` new
keys (UTC days). Revoking is never capped. Every action is written to `provisioning_log`.

```bash
./bin/ss3 provisioner create --name spamshield.cloud --network 203.0.113.6 --network 2001:db8::6
./bin/ss3 provisioner list
./bin/ss3 provisioner adopt 4710 --provisioner 51 --ref 1234   # an existing customer, by the shop's id
./bin/ss3 provisioner log --days 7
./bin/ss3 provisioner disable 51                               # revoke its keys; accounts keep working
```

---

## Who can change what

| Who | Can |
|---|---|
| The operator, with `./bin/ss3` on the server | Everything on this page |
| A provisioner, over `/v3/provisioning/*` | What *Provisioners* lists, for its own accounts only |
| A client, with its own key | Read its own account with `GET /v3/account` (or legacy `GET /account`): the account's id, name, quota and sites, the calling key's hint, scopes and pin, and the site the request was attributed to |

---

## Commands

### API keys

```bash
./bin/ss3 api-key create --licence 42                       # ss_ key, default scopes
./bin/ss3 api-key create --licence 42 --scopes classify     # classify only
./bin/ss3 api-key create --licence 42 --legacy              # 32-character key, legacy routes only
./bin/ss3 api-key create --licence 42 --site example.com    # a site key, pinned
./bin/ss3 api-key list --licence 42                         # hints, scopes and pins
./bin/ss3 api-key scopes 133 --add fleet --remove events
./bin/ss3 api-key pin 133 example.com                       # or --clear
./bin/ss3 api-key revoke --id 133
./bin/ss3 api-key rehash                                    # hash keys inserted by hand
```

The key is printed once, when it is created. Only its hash is stored.

### Managing accounts and sites

```bash
./bin/ss3 accounts create --email owner@example.com --name "Example Ltd" --max-sites 5
./bin/ss3 accounts list
./bin/ss3 accounts show owner@example.com                   # details, sites and keys
./bin/ss3 accounts update 42 --report-weekday monday --max-sites none
./bin/ss3 sites import --dry-run                            # what history would create
./bin/ss3 sites import --account 42                         # owner for unclaimed domains
./bin/ss3 sites assign example.com --account owner@example.com
./bin/ss3 sites update staging.example.com --dev
./bin/ss3 sites list --account 42
```

- Accounts are the rows `ss3 licence` also manages. They can be named by id or email.
- `sites import` reads 90 days of `ip_log` callers, `recent_messages` hosts and allow-list
  group names. A group matching a domain (`example-co-uk` for `example.co.uk`) makes its
  licence the owner; `--account` owns the rest.
- `sites assign` creates a site or moves it to another account. It refuses while keys of
  the old owner are pinned to it.
