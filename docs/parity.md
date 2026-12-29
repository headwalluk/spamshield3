# Scoring Parity with Spam Shield 2

For developers. Spam Shield 3 began as a port of Spam Shield 2 (ss2), and a contact message must still
get the score ss2 gave it. This page lists the behaviour that has to be kept, including some that
looks wrong, and how to check that a change hasn't moved a score.

## The rule

Nothing may move the score an existing contact-form request gets, on `POST /message` or on
`POST /v3/classify/contact-message`. The constants in `src/scoring/config.ts` are ss2's v2.25.0
values. The response contract follows v2.27.0.

One exception is agreed: imported bad networks may raise the score of senders inside them
([imported-networks.md](imported-networks.md)).

## Checking a change

Both tools run the real scoring stack in-process against the database in `.env`. Neither binds a port
or writes to the database.

```bash
# Legacy results before and after a change to a legacy classifier: must be identical
npx tsx tools/parity/snapshot-legacy-message.ts before.jsonl
npx tsx tools/parity/snapshot-legacy-message.ts after.jsonl
diff before.jsonl after.jsonl

# v3 against legacy, for every payload: must be clean
npx tsx tools/parity/diff-v3-contact-message.ts
```

The snapshot is needed as well as the differential, because both sides of the differential run the
changed code.

The payloads are captured form submissions. They hold personal data, so they live in `var/`, which is
gitignored, and they are not part of this repository. Pass your own payload directories as arguments.

## Scoring traps

- **Phrase and word scores are rounded twice:** to 2 decimal places in the scanner, then to 3 by the
  aggregator.
- **The accumulators work in a different order.** The phrase scanner applies the score, then adds
  0.2. The word scanner adds 0.1 first.
- **Classifiers are summed in registration order.** It is also the key order of the `classifiers`
  object. Adding a classifier adds a key to every legacy response.
- **Notes are in completion order.** Synchronous classifiers add theirs in registration order, and
  `sender-ip-reputation`, which queries the database, comes after them.
- **Every field value becomes a string before scoring.** `regex-tester` and `url-scanner` would throw
  on a `null`.
- **A `message` that isn't a string is refused by the route schema**, not converted in the pipeline.
- **`regexes[].score` is the rule's score, but `urls[].score` is the host's total.** Both are in the
  recorded output, so neither can be renamed.
- **Regex rules are shared between requests and have the `g` flag**, so `lastIndex` persists. Use
  `match` or `matchAll`, never repeated `.test()` or `.exec()`.
- **Every score is rounded to 3 decimal places, then summed, then the total is rounded again.** Some
  classifiers have already rounded to 2. None of the steps can be merged or left out.
- **The thresholds are inclusive,** and spam is tested first: exactly 2.9 is spam, and exactly -0.2 is ham.
- **An email address that appears in two fields is scored twice.**
- **A score that isn't a finite number becomes 0** and is recorded as a fault. This differs from ss2, where
  one NaN made any message neutral. It changes no message that ss2 scored correctly.
- **The tokeniser reads UTF-16 code units, not code points.** Characters such as `𝕳` drop out. A
  `for...of` loop would keep them and change every script percentage.

The quirks of the rule lookups are in [rule-lookups.md](rule-lookups.md) §9, and those of the exported
blocklist in [blocklist.md](blocklist.md) §4.

## How the port was checked

Each part was compared with the strongest evidence there was: Spam Shield 2's recorded results for real
submissions first, then both programs reading the same database.

| Part | Identical results |
|---|---|
| Tokeniser | 1,693 of 1,693 fields |
| Rule lookups | 14 of 14 lists, 8,115 of 8,115 reads |
| Classifiers | 16,478 of 16,478 |
| Total score | 1,461 of 1,461 recorded verdicts |
| Reputation | 1,540 of 1,540 addresses |
| Whole legacy API | 1,498 of 1,498 requests |

The last row found a fault the others had missed: an empty list of trusted networks, which looked like an
ordinary "not trusted" answer for every address. That is why the server now refuses to start without it.

## What the recorded messages can't check

ss2 recorded each message after tokenising it, never as sent. So the recorded results can't check:

- the tokeniser itself, which is tested against output frozen from ss2's own
  (`tests/fixtures/tokeniser-ss2-pins.json`)
- `url-scanner`, `regex-tester` and the single-word check in `sanity-checker`, which read the raw body
- `sender-ip-reputation`, whose answer depends on when it was asked

Changes to those need the snapshot, with payloads that hold the raw body.

## Prototype keys

A plain object used as a rule map returns junk for a key such as `constructor`, and silently drops a
write to `__proto__`. Both can arrive as form field names or words in a message. Rule maps are built
with `emptyRuleMap()`, which has no prototype.

The effect was a way past the scorer: a message containing the word `constructor` got a function for a
score, the total became NaN, and the verdict was neutral.

## Legacy API

- **Four routes need calls left, but only two use one:** `GET /ip/:ipAddress` and `POST /message`. Changing
  that changes what customers are charged for.
- **The caller's host name isn't lower-cased,** so a leading `WWW.` stays. It names allow-list groups and is
  stored with events, so folding it would split existing groups.
- **A revoked key and an account on hold look like an unknown key,** because the query returns no row.
- **`POST /message` echoes `scriptRestriction` back, but not `countryRestriction`.**
- **`GET /status/bad-countries` sorts text, not numbers:** the padded total, then the country code, which
  decides ties.
- **Resetting one event type answers 400.** ss2 answered 200 and did nothing.

## Cold start

ss2 loaded each rule table on its first scheduled reload, so it under-scored messages for 11 to 22
minutes after every restart. Spam Shield 3 loads every lookup, the service table and the trusted
networks before it opens the port, and refuses to start if a rule table can't be read.

## Reputation

The steps run in this order, and the order shows in the result:

1. Start at 0.95, with every flag false.
2. Look for a trusted source: the allow-list first, then the trusted networks.
3. A bad network sets the score to 0 and `isHardBlocked` to true.
4. Unless the address is trusted, set the flags from its logged events and take their weights off.
5. Limit the score to between 0 and 1, and round it to 2 decimal places.
6. A trusted address then scores 1, even inside a bad network.

Behaviour to keep:

- **The weights and the starting score were inline in ss2's controller.** They are now in
  `src/scoring/config.ts`, with the same values.
- **`isVulnProber` falls back to the wrong counter.** If its threshold were 0 or less, it would test
  the network-abuse count. The threshold is 1, so this doesn't happen.
- **A bad network with any `ip_log` row reports `isHardBlocked: false`.** Its score is still 0. Logging an
  `always-allow` event would add such a row, so `POST /ip/:ipAddress` refuses it.
- **IPv6 addresses are never matched against `bad_networks`.**
- **The custom provider's IPv6 list grows on each reload,** because ss2 clears only the IPv4 one.
  Duplicates don't change an answer.

## Schema

- **`ip_log` has five `is_*` flags, not an event-type column.** ss2's reputation query runs on them
  unchanged. SQL `ENUM` isn't used anywhere: use a lookup table or flags.
- **Score columns are `FLOAT`, not `DOUBLE` or `DECIMAL`,** declared with `specificType('score', 'float')`. Knex's `.float()`
  makes a `float(8,2)`, which silently rounds a third decimal place.
- **`event_date` and `call_date` are real `DATE` columns.** `ip_log.failed_logins`,
  `ip_log.is_crawler` and an index the primary key already covered are gone.
- **Addresses are stored as text.** Packed addresses would be smaller, but would change every
  reputation read and write.
- **`api_keys.language` is kept for compatibility only.** It was never useful.
- **`recent_messages.result` is a `varchar(128)`** holding about 110 characters of JSON. Another field
  in `classification` would be cut off mid-JSON.
- **`recent_messages.message_body` is the tokenised body,** not the one sent. Storing the raw text
  would keep more personal data, so it needs a decision first.

`tests/migration-guards.test.ts` fails if a migration uses `.float(` or `ENUM(`.

## Adopting a Spam Shield 2 database

A copy of an ss2 database already has every table migration `001` creates, but no migration history.
`ss3 db baseline` records `001` as done, and `ss3 db migrate` then runs the rest. `migrate` refuses to
run before that, and both refuse a database with only some of the tables.

`ss3 db rollback` refuses any batch containing `001`, because undoing it drops every table.
