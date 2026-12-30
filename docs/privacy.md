# Personal Data and Retention

For operators. What SpamShield stores about the people behind a submission, and for how long.

## What is stored

| Table | Holds | Kept for |
|---|---|---|
| `classifications` | `/v3` requests as sent, with their verdicts | Scrubbed after `SS3_CLASSIFICATION_RAW_RETENTION_DAYS` (30). Rows aren't deleted |
| `recent_messages` | Legacy `POST /message` submissions: simplified body, fields, sender address | `SS3_RETAIN_MESSAGES_DAYS` (4) |
| `ip_log` | Abuse events against IP addresses, with the calling site | 46 to 101 days, by event type |
| `daily_event_totals` | How many events of each type were recorded each day. No addresses | Not deleted |
| `ip_always_allow` | Addresses an account has allowed | Until they expire or are removed |
| `api_call_log` | One row per metered call, without its content | `SS3_RETAIN_API_CALL_LOG_DAYS` (90) |

Nothing expires by itself. `ss3 db clean` does the purging and scrubbing, and `ss3 blocklist update`
runs it, so one of them must be in cron ([deployment.md](deployment.md)).

Backups made by `ss3 db backup` hold all of it, and aren't deleted for you.

## Classifications

Each v3 classification is stored in `classifications`, with the request as sent (`input`) and
the rule-level detail callers never see (`detail`). The request holds personal data: names,
email addresses, IP addresses and message text. On a self-hosted instance the operator is the
data controller for it.

**The scrub.** `ss3 db clean` (run nightly by `blocklist update`) scrubs every classification
older than `SS3_CLASSIFICATION_RAW_RETENTION_DAYS` and stamps `scrubbed_at`. The row keeps its
verdict, score, profile, site and reference. In `input`:

- `author.email` becomes `{ hash, domain }` and `client.ip` becomes `{ hash, network }`, with the
  network the address's /24 (IPv4) or /48 (IPv6). `client_ip_bin` is cut to the same network.
- Every other string or number becomes `{ hash }`: names, phone numbers, usernames, message
  text and form values. A key the scrub doesn't know is hashed too.
- Kept as sent: `reference`, `client.userAgent`, `client.acceptLanguage`, `content.format`,
  `context.*`, `signals.*` and `policy.*`. Booleans and nulls are kept everywhere.

In `detail`, an email address becomes `{ hash, domain }`, and any longer text with an address in it becomes
`{ hash }`. The rest is kept, since it holds rule names, scores and hosts rather than what the person wrote.
`scrub_version` records which version of these rules a row has had. When they change, the next `db clean`
scrubs the detail of older rows again. A column whose JSON doesn't parse
is replaced with `{ "scrubError": ... }`, and `db clean` warns with the count.

Hashes are HMAC-SHA256 under `SS3_CLASSIFICATION_HASH_SALT`, so the same address hashes the same way
across rows, for statistics and duplicate detection. Keep the salt stable and private: a new salt
stops new hashes matching old ones.

**Passwords.** Any key containing `pass` is left out of `input` as the request arrives. Text in `detail` that
held its value is replaced with `[not stored: held a password]`.

**Opting out.** An account with `licences.store_inputs` set to 0 has its classifications stored
already scrubbed, stamped at the time of the request.

Rows aren't deleted. `recent_messages`, which holds legacy traffic, is still purged after
`SS3_RETAIN_MESSAGES_DAYS`.
