# The `ss3` Command

For operators. Run it from the project root as `./bin/ss3 <group> <command>`. It reads the same `.env` as
the server ([configuration.md](configuration.md)). Add `--help` to any command for its options.

Lists and results go to stdout. Warnings and errors go to stderr.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | The command failed |
| 2 | Unknown command, or missing or invalid arguments |
| 4 | An import was refused because the download looked wrong. The stored copy is kept |
| 78 | The settings are wrong, or the database can't be used. The message lists what to fix |
| 141 | Whatever was reading the output closed it early, as `\| head` does |

`ss3 db shell` exits with the `mysql` client's own code, and a command stopped by a signal exits with 128
plus the signal's number.

## Database

| Command | Does |
|---|---|
| `ss3 db migrate` | Run every pending migration |
| `ss3 db status` | List applied and pending migrations |
| `ss3 db rollback` | Undo the last batch. `--all` undoes every batch. Refused if it would undo `001`, which drops every table |
| `ss3 db baseline` | Adopt a copy of a SpamShield 2 database ([parity.md](parity.md#adopting-a-spamshield-2-database)). `--yes` skips the question |
| `ss3 db import-ss2-rules` | Replace the rules with a SpamShield 2 database's. `--yes` skips the question |
| `ss3 db backup` | Write a compressed dump to `SS3_BACKUP_DIR` |
| `ss3 db list` | List the backups |
| `ss3 db restore <file>` | Replace every table with a backup's. `--yes` skips the question |
| `ss3 db clean` | Delete rows past their retention, and scrub old classifications ([privacy.md](privacy.md)) |
| `ss3 db query <sql>` | Run one statement. Only reads are allowed without `--force` |
| `ss3 db shell` | Open a `mysql` session. Extra arguments are passed on |

## Accounts, keys and sites

What these are is in [accounts-sites-and-keys.md](accounts-sites-and-keys.md). An `<account>` is an id or an
email address.

| Command | Does |
|---|---|
| `ss3 accounts create` | Create an account. `--email` identifies it |
| `ss3 accounts list` | List accounts with their sites and keys |
| `ss3 accounts show <account>` | Show one |
| `ss3 accounts update <account>` | Change one |
| `ss3 licence create` | Create an account the older way, with `--title` and no email |
| `ss3 licence list` | List accounts and their key counts |
| `ss3 api-key create` | Create a key for `--licence <id>`. It is shown once |
| `ss3 api-key list` | List keys, masked. `--licence` limits it to one account |
| `ss3 api-key scopes <id>` | Show a key's scopes, or change them with `--add` and `--remove` |
| `ss3 api-key pin <id> [domain]` | Tie a key to one site, or untie it with `--clear` |
| `ss3 api-key networks <id>` | Show where a key may be used from, or change it with `--add`, `--remove` and `--clear` |
| `ss3 api-key revoke [key]` | Switch a key off, by value or by `--id` |
| `ss3 api-key rehash` | Hash keys that were added by hand in SQL |
| `ss3 sites list` | List sites. `--account` limits it to one account |
| `ss3 sites import` | Create sites from past traffic. Try `--dry-run` first. `--account` owns what nobody claims, `--days` sets how far back to look, and `--all` lists every domain |
| `ss3 sites assign <domain>` | Give a domain to `--account`, creating the site if needed |
| `ss3 sites update <domain>` | Set its `--title`, or mark it `--dev` or `--live` |

Options for accounts:

- `accounts create` and `accounts update`: `--email`, `--name`, `--title`, `--quota`, `--plan`, `--max-sites`,
  `--max-keys`, `--report-weekday`, `--reporting-email`, `--reporting-cc`
- `accounts create` and `licence create`: `--admin`, `--unmetered`, `--inactive`
- `licence create` also takes `--quota`
- `accounts update`: `--pause` and `--unpause`, `--block` and `--unblock`, `--activate` and `--deactivate`

Options for `api-key create`: `--scopes`, `--site`, `--notes`, `--legacy` for a key the
[legacy routes](api-legacy.md) accept, and `--language`, which is stored but not used.

## Selling accounts

For a shop that creates accounts over the API
([accounts-sites-and-keys.md](accounts-sites-and-keys.md#provisioners)).

| Command | Does |
|---|---|
| `ss3 provisioner create` | Create a shop's account and key, with `--name`, `--email` and the `--network` it may call from. `--any-network` is for testing only |
| `ss3 provisioner list` | List them |
| `ss3 provisioner disable <account>` | Revoke a shop's keys. The accounts it created keep working |
| `ss3 provisioner adopt <account>` | Put an existing account under a `--provisioner`, with the shop's own `--ref` for it |
| `ss3 provisioner log` | What shops have done. Limit it with `--provisioner`, `--account` and `--days` |
| `ss3 plans list` | List the plans, and how many accounts are on each |
| `ss3 plans update <name>` | Change a plan and every account on it: `--title`, `--quota`, `--max-sites`, `--max-keys` |

## Correcting the scoring

Examples are in [rules.md](rules.md).

| Command | Does |
|---|---|
| `ss3 messages review` | Step through recent messages, acting on each |
| `ss3 messages list` | List the same messages |
| `ss3 messages show <id>` | Show one in full |
| `ss3 messages dismiss [ids...]` | Mark messages as reviewed. `--all-listed` marks everything the filters list |
| `ss3 messages set-spam <id>` | Record 6 spam events against the sender's address, and dismiss |
| `ss3 messages reset-reputation <id>` | Delete the address's history for every account, and dismiss. `--yes` skips the question |
| `ss3 bad-web-host show <host>` | Show how a host is scored |
| `ss3 bad-web-host add <host>` | Add one, with `--score`. `--partial` covers its subdomains, and `--permanent` flags the rule as permanent |
| `ss3 bad-web-host score <host> <score>` | Change its score |
| `ss3 bad-web-host remove <host>` | Remove it |
| `ss3 bad-phrase show <phrase>` | Show a phrase as it is matched, and the rules for it |
| `ss3 bad-phrase add <phrase>` | Add one, with `--score` |
| `ss3 bad-phrase score <phrase> <score>` | Change its score |
| `ss3 pattern-rule list` | List the registration rules |
| `ss3 pattern-rule show <slug>` | Show one, with its examples |
| `ss3 pattern-rule test <value>` | Show which rules a value matches. `--target` is `email` or `username` |
| `ss3 pattern-rule add <slug>` | Add one: `--target`, `--purpose`, `--pattern`, `--score`, `--description`, and examples in `--match` and `--miss` |
| `ss3 pattern-rule score <slug> <score>` | Change its score |
| `ss3 pattern-rule enable <slug>` | Switch it on |
| `ss3 pattern-rule disable <slug>` | Switch it off |
| `ss3 blocked-email list` | List blocked addresses. `--search` filters them |
| `ss3 blocked-email show <address>` | Show one, however it is spelt |
| `ss3 blocked-email test <text>` | Show the addresses in some text, and which are blocked |
| `ss3 blocked-email add <address>` | Block one, with `--score` and a `--note` |
| `ss3 blocked-email score <address> <score>` | Change its score |
| `ss3 blocked-email remove <address>` | Unblock it |

- `messages list`, `review` and `dismiss` share these filters: `--max-score`, `--min-score`, `--scan`, `--limit`,
  `--caller` and `--include-dismissed`.
- The `bad-phrase` commands take `--language`, which is `en` by default.

## Addresses and networks

| Command | Does |
|---|---|
| `ss3 allow-list show <ip>` | Show the allow-list groups an address is in |
| `ss3 allow-list groups` | List the groups and their sizes |
| `ss3 allow-list remove <ip>` | Remove an address |
| `ss3 allow-list remove-group <group>` | Remove a whole group |
| `ss3 blocklist update` | Import the public lists, write the blocklist, update the daily totals and purge old data. For cron. `--daily` adds the once-a-day imports, and `--import-only` stops after importing |
| `ss3 blocklist import` | Only import the public lists. `--dry-run` changes nothing |
| `ss3 blocklist create` | Only write the blocklist. `--dry-run` writes to a temporary file |
| `ss3 networks import` | Import the Spamhaus DROP ranges |
| `ss3 networks status` | Show their number and age |
| `ss3 networks clear <source>` | Remove them |
| `ss3 asns import` | Import the datacenter ASNs |
| `ss3 asns status` | Show their number and age |
| `ss3 asns clear <source>` | Remove them |

- The `allow-list` commands take `--licence <id>`. The two that remove need it if more than one account has
  the address or group.
- `networks import` and `asns import` take `--dry-run`, which only downloads and checks, and `--force`, which
  accepts an unusual number of entries.

More on each: [blocklist.md](blocklist.md), [imported-networks.md](imported-networks.md),
[datacenter-asns.md](datacenter-asns.md).

## Activity

| Command | Does |
|---|---|
| `ss3 metrics refresh` | Bring the daily event totals up to date ([metrics.md](metrics.md)). `ss3 blocklist update` does it too |

## Diagnostics

| Command | Does |
|---|---|
| `ss3 lookups load` | Load every rule list and show how many rules each has |
| `ss3 lookups show <name>` | Print one list as the scorer sees it |
| `ss3 parity export` | For developers: save a SpamShield 2 database's recent messages, with `--out`, `--limit` and `--compact`. The file holds personal data |
| `ss3 parity info` | Describe such a `--file` |

## Short names

`account`, `site`, `plan`, `msg`, `host`, `phrase`, `pattern` and `blocked-emails` also work, for `accounts`,
`sites`, `plans`, `messages`, `bad-web-host`, `bad-phrase`, `pattern-rule` and `blocked-email`.
