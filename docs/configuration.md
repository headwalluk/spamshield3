# Configuration

For operators. Settings are read from `.env` in the project root and from the process environment, which
wins. [`.env.sample`](../.env.sample) lists them all with their defaults.

- **`.env` must be private.** Nothing starts if anyone but its owner has access: `chmod 600 .env`.
- **Every problem is reported at once,** with exit code 78, and nothing is started or changed.
- **An unknown `SS3_` name is a warning,** since it is probably a typo.
- **Settings are read at start-up.** After an edit, reload the app.
- **Switches** take `true` or `false`, and also `1`/`0`, `yes`/`no` and `on`/`off`.
- **Relative paths** are from the project root.
- **Old names without the prefix** (`PORT`, `DB_HOST`) still work, with a warning each. They will stop
  working in a later release.

## Server

| Setting | Default | Purpose |
|---|---|---|
| `SS3_ENVIRONMENT` | `production` | `development` logs each request, and adds a `diagnostics` block to legacy responses |
| `SS3_LOG_LEVEL` | `info` | `warn`, `info` or `debug`. Errors are always logged |
| `SS3_HOST` | `0.0.0.0` | Address to listen on. Use `127.0.0.1` behind a proxy on the same machine |
| `SS3_PORT` | `5041` | Port to listen on, shared by every worker |

## Database

| Setting | Default | Purpose |
|---|---|---|
| `SS3_DB_HOST` | `127.0.0.1` | |
| `SS3_DB_PORT` | `3306` | |
| `SS3_DB_NAME` | required | |
| `SS3_DB_USER` | required | |
| `SS3_DB_PASSWORD` | required | |

## Trusted networks

Search engine crawlers, payment providers and similar are always trusted.

| Setting | Default | Purpose |
|---|---|---|
| `SS3_HEADWALL_API_URL` | empty | An HTTP endpoint listing your own hosts, to trust them too. It must answer in the format `src/reputation/headwall-provider.ts` reads |
| `SS3_HEADWALL_API_KEY` | empty | The key for it. Set both or neither: without them there is a warning at start-up. If the list can't be loaded, the server logs an error and tries again every minute, and the blocklist isn't rebuilt |
| `SS3_EXCLUDE_AI_CRAWLERS_FROM_TRUSTED` | `false` | Judge Applebot, ChatGPT-User, GPTBot and OAI-SearchBot on their behaviour. Changes scores |

## The `/v3` API

| Setting | Default | Purpose |
|---|---|---|
| `SS3_SERVER_NAME` | `SpamShield` | The product name clients may show |
| `SS3_INSTANCE_NAME` | empty | This instance's public host name |
| `SS3_KEY_SIGNUP_URL` | empty | Where a client sends someone to get a key |
| `SS3_DISABLED_KINDS` | empty | Comma-separated kinds to switch off. Their routes answer 503 |

## Sites and clients

| Setting | Default | Purpose |
|---|---|---|
| `SS3_SITE_AUTO_REGISTER` | `false` | Create a site the first time a key names an unknown domain. Run `ss3 sites import` before turning it on |
| `SS3_TRUSTED_PROXIES` | empty | Addresses or CIDRs of proxies whose client-address header is believed. Empty uses the socket address |
| `SS3_CLIENT_IP_HEADER` | `x-forwarded-for` | The header those proxies set |
| `SS3_PROVISIONING_MAX_ACCOUNTS_PER_DAY` | `20` | New accounts each provisioner may create per UTC day |
| `SS3_PROVISIONING_MAX_CHANGES_PER_DAY` | `100` | Other changes each may make |
| `SS3_PROVISIONING_MAX_KEYS_PER_DAY` | `200` | Keys each may create |

The client address is used only to check a key's
[allowed networks](accounts-sites-and-keys.md#allowed-networks). Behind Cloudflare and a local proxy, use
`127.0.0.1,::1` and `cf-connecting-ip`, and make sure the proxy can only be reached through Cloudflare.

## Files

| Setting | Default | Purpose |
|---|---|---|
| `SS3_BACKUP_DIR` | `var/backups` | Where `ss3 db backup` writes |
| `SS3_BLOCKLIST_DIR` | `var/blocklist` | Where the exported blocklist is written. Point it at a directory your web server publishes |
| `SS3_RBL_SIDELOAD_FILE` | empty | A file of your own addresses, one per line, to include in the blocklist |

## Retention

Whole days. `ss3 db clean` applies them ([privacy.md](privacy.md)).

| Setting | Default | Applies to |
|---|---|---|
| `SS3_CLASSIFICATION_RAW_RETENTION_DAYS` | `30` | `/v3` requests, before their personal data is replaced with hashes |
| `SS3_CLASSIFICATION_HASH_SALT` | required | The salt for those hashes: 32 characters or more, private, and never changed |
| `SS3_RETAIN_MESSAGES_DAYS` | `4` | Legacy messages |
| `SS3_RETAIN_SPAM_DAYS` | `46` | Spam events |
| `SS3_RETAIN_NETWORK_ABUSE_DAYS` | `91` | Network-abuse events |
| `SS3_RETAIN_VULN_PROBE_DAYS` | `91` | Vulnerability-probe events |
| `SS3_RETAIN_FAILED_LOGIN_DAYS` | `46` | Failed-login events |
| `SS3_RETAIN_HARD_BLOCK_DAYS` | `101` | Hard blocks |
| `SS3_RETAIN_API_CALL_LOG_DAYS` | `90` | The log of metered calls |

## Spam Shield 2 import

Used only by `ss3 db import-ss2-rules` and `ss3 parity export`, which only read from it.

| Setting | Default |
|---|---|
| `SS2_DB_HOST` | `127.0.0.1` |
| `SS2_DB_PORT` | `3306` |
| `SS2_DB_NAME` | empty |
| `SS2_DB_USER` | empty |
| `SS2_DB_PASSWORD` | empty |
