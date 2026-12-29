# Rule Lookups & Periodic Reload

**Status:** stable — this describes a core mechanism of SpamShield and is not expected to change
often. Amend it when the behaviour changes; do not rewrite it to match a refactor.

**Audience:** anyone changing how rules reach the scoring pipeline, tuning the reload cadence, or
sizing a deployment.

**Code:** `src/lookups/` (implementations, registry, schedule), `src/scoring/lookups.ts`
(the interfaces the scoring core depends on), `tests/lookups.test.ts` (behaviour pins).

---

## 1. What this is

SpamShield scores a message by matching it against rule sets: bad words, bad phrases, bad opening
phrases, whole known-spam messages, bad and trusted web hosts, bad networks, bad field values,
country scores, regular-expression tests, salutations, and a list of datacenter ASNs.

Those rules live in MariaDB, but **they are never read from MariaDB while scoring a message.** Each
process holds the entire rule set in its own memory and refreshes it on a timer. A scoring request
touches RAM only.

There are fourteen lookups, all read from database tables. `datacenter-asns` also starts from a
version-controlled JSON file ([datacenter-asns.md](datacenter-asns.md)).

---

## 2. Why in memory

A single message is scored against **thousands** of rules — currently ~2,900 phrases, ~1,200 web
hosts, ~800 opening phrases, ~400 words, and more. The pipeline runs every classifier over every
applicable rule.

Doing that against the database would mean either thousands of round trips per message, or pushing
the matching into SQL, where the tokenised, homoglyph-folded comparison SpamShield relies on cannot
be expressed. In RAM, a full scan is a few hundred microseconds of array and hash lookups.

The rules also barely change — a handful of additions a day. Data this static and this hot is
exactly what an in-process cache is for. The whole set is ~7,000 rules and a few hundred kilobytes
per process; holding it is cheap.

**Consequence to keep in mind:** a rule added to the database is not live until the next reload of
that lookup — up to 25 minutes, and independently per process. That is a deliberate trade, not a
bug. Anything needing immediate effect (a hard block, say) must not be implemented as a lookup rule.

---

## 3. Rules are canonicalised at load time, not at match time

Four lookups — `bad-words`, `bad-phrases`, `bad-opening-phrases`, `bad-whole-messages` — pass every
rule through the **tokeniser** as they load it, with `skipSalutations = true`.

This is why the rule tables can hold readable English (`Cheap-Viagra!`) and still match obfuscated
spam: both the rule and the message end up in the same vocabulary — diacritics folded, homoglyphs
mapped, punctuation replaced by spaces, spaces collapsed. Doing it at load time means the cost is
paid once per reload instead of once per message.

It also means **the tokeniser and the rules are coupled**: a change to tokenisation changes what
every stored rule canonicalises to, and therefore what matches. See `src/scoring/tokeniser.ts`.

`salutations` is the deliberate exception — lower-cased and trimmed only, never tokenised. Peeling
happens partway through tokenisation, against a string still being assembled, so a fully
canonicalised salutation would not line up.

---

## 4. The reload cycle

### 4.1 Population at boot

`registry.loadAll()` populates all fourteen lookups **before the HTTP server binds a port**, and a
failure is fatal — the process exits rather than starting.

This is a deliberate divergence from SpamShield 2, which registered its timers at boot and
populated nothing until each timer's first tick. Every ss2 process therefore scored messages
against an **empty rule set for the first 11–22 minutes after any restart or deploy**, silently
under-scoring everything it saw. Nothing alerted, because the service looked perfectly healthy.

Refusing to start is the honest failure mode: a load balancer can route around a process that is
not listening, but it cannot detect one that is answering with no rules loaded.

### 4.2 Staggering within a process

Each lookup reloads on its own period, spread across 11–25 minutes:

| Lookup | Period | Lookup | Period |
|---|---|---|---|
| `bad-web-hosts` | 11 min | `bad-fields` | 17 min |
| `bad-words` | 12 min | `salutations` | 18 min |
| `trusted-web-hosts` | 13 min | `bad-phrases` | 19 min |
| `bad-whole-messages` | 14 min | `bad-opening-phrases` | 20 min |
| `regex-tests` | 15 min | `bad-networks` | 22 min |
| `countries` | 16 min | `datacenter-asns` | 25 min |
| `pattern-rules` | 23 min | `blocked-emails` | 24 min |

`bad-networks` also holds the ranges from `ss3 networks import` (`docs/imported-networks.md`).

These periods are inherited from ss2 and there is no reason to change them. The mostly-prime spread
keeps the eleven reloads from converging on the same moment.

### 4.3 Staggering across processes

SpamShield runs under PM2 in cluster mode. **Each worker maintains its own independent copy of the
rules** — the same model as the legacy multi-process deployment. There is no shared cache and no
coordination, which means a worker's view of the rules is always self-consistent, and one worker
mid-reload cannot affect another.

Because reloads are driven by cron, which fires on wall-clock boundaries, every worker would
otherwise reload the same lookup at exactly the same instant. Each worker therefore offsets its
schedule by `workerIndex × 10` seconds, taken from `NODE_APP_INSTANCE`, which PM2 sets. With systemd it is set in
the unit ([deployment.md](deployment.md#several-processes)):

```
worker 0   0 */19 * * * *     reloads bad-phrases at 00:00, 19:00, 38:00 …
worker 1  10 */19 * * * *     reloads bad-phrases at 00:10, 19:10, 38:10 …
worker 2  20 */19 * * * *     reloads bad-phrases at 00:20, 19:20, 38:20 …
```

Offsets wrap at 60 seconds, so a cluster of more than six workers has pairs sharing a slot. That is
accepted — it is still a sixfold improvement on everything firing at once, and see §5 for why the
blocking window being spread is only about ten milliseconds.

Outside PM2 (`npm run dev`), `NODE_APP_INSTANCE` is unset and the index normalises to 0.

---

## 5. What the staggering actually protects — read this before tuning it

**It protects the event loop, not the database.** This is the single most misread part of the
design, so the measurements are recorded here.

Reloading the largest lookup, `bad_phrases` (2,902 rules), takes **~9.5 ms**, of which the SQL
`SELECT` is **~0.9 ms**. The other ~90% is CPU: re-tokenising every rule. A full twelve-lookup cycle
is ~17 ms. That work is **synchronous**, so the worker serves no requests while it runs.

Database load, by contrast, is negligible and always was. The eleven periods produce ~43 queries per
hour per worker; a four-worker cluster therefore issues roughly **one lookup query every 21
seconds**, each around a millisecond. The tables are small, static, and entirely cache-friendly. No
plausible cluster size makes this matter.

So:

- **Do not** justify or extend the staggering as protection against a database stampede. There is no
  stampede, and framing it that way invites someone to "optimise" the offsets away after observing —
  correctly — that the database is idle.
- **Do** treat it as tail-latency smoothing. Without offsets, all workers stall for ~10 ms
  simultaneously, several times an hour, and the whole cluster hiccups together. With offsets, at
  most one worker is busy at a time.
- If reload cost grows materially (a much larger rule set, or more expensive canonicalisation),
  the thing to revisit is whether the work should be chunked or moved off the request thread —
  not the offsets.

**Historical note:** ss2 used `setInterval`, under which workers drifted apart for free, since each
started at a slightly different moment. Adopting node-cron traded that property away by aligning
everything to the wall clock. The per-worker offset buys it back explicitly.

---

## 6. Reload semantics

Each lookup builds its new store **beside** the old one and swaps a single reference when it is
complete. Consumers always read through a getter, so:

- A request in flight sees either the whole old rule set or the whole new one, never a torn mixture.
- A **failed** reload leaves the previous rules serving. A database blip degrades to slightly stale
  rules, never to no rules. Failures are logged, and the next tick retries.

This differs from ss2, which mutated its arrays and objects in place (`while (arr.length) arr.pop()`
then refill) because consumers had captured them by reference at `require` time. For the same rows
the resulting store is identical — verified field-for-field, see §8.

---

## 7. Structure, and the seam that matters

```
src/scoring/lookups.ts     interfaces + row shapes — pure, no knex, no I/O
src/lookups/<name>.ts      one DB-backed implementation each
src/lookups/store.ts       the shared reload mechanic (query → build → swap)
src/lookups/index.ts       registry: builds all fourteen, loadAll(), start(), stop()
src/data/                  datacenter-asns.json (the shipped ASN list)
```

**Classifiers depend on the interfaces, never on knex.** That is what lets a classifier be
unit-tested against a hand-built object holding three rules instead of a populated database, and it
is the same seam the tokeniser already uses for its salutation lookup. Keep it: a classifier that
imports `db` directly has broken the scoring core's purity and will be a problem for the parity
harness.

Each implementation splits into a **pure `build*(rows)` function** and a thin `create*Lookup(db)`
wrapper. The quirks live in the pure half, which is why they can be pinned without a database.

---

## 8. Operating and verifying

```bash
ss3 lookups load          # populate everything, print per-lookup rule counts and periods
ss3 lookups show <name>   # dump one lookup's in-RAM contents
curl /health/lookups      # live rule counts for THIS worker — reads no database
```

`/health/lookups` reports what the worker would actually score against right now, which is how a
stalled reload becomes visible before it shows up as a drop in the spam catch rate. Note that in a
cluster it answers for whichever worker took the request.

**Parity verification.** The lookups were validated by loading ss2's own eleven lookup modules
alongside the port and pointing **both at the same database**, so any difference is porting logic
rather than data. Every store was compared field-for-field and every getter called across the full
rule set: 14/14 stores and 8,115/8,115 getter calls identical. The harness is
`var/scratch/diff-lookups.ts` (gitignored — it reads the ss2 project).

**`datacenter-asns`** has its own document: [datacenter-asns.md](datacenter-asns.md).

---

## 9. Preserved quirks

These are ss2 behaviours reproduced deliberately because they affect scoring output. Each is pinned
in `tests/lookups.test.ts`. **Do not tidy them without re-baselining the parity harness** — see
[parity.md](parity.md).

- **`bad-words.getScore(language, word)` ignores its `language` argument.** ss2 shadows the
  parameter with a loop variable, so every language is searched; it also breaks only on a *positive*
  score, so a word scored 0 in one language falls through to another's score. This is why the word
  scanner behaves as one cross-language list.
- **`bad-web-hosts` always prepends a dot to a partial rule.** ss2's guard is
  `partialFqdn.substr(0) != '.'`, but `substr(0)` returns the whole string, so the test never fires.
  Live constraint: partial rules must be stored **bare** (`vercel.app`, not `.vercel.app`) — a rule
  with a leading dot becomes `..vercel.app` and can never match.
- **The rule tables de-duplicate in opposite directions.** `bad_phrases` and `bad_opening_phrases`
  keep the *first* row for a canonicalised phrase; `bad_words` keeps the *last*.
  `bad_whole_messages` does not de-duplicate at all and keeps rows that canonicalise to empty.
- **`bad_fields` is indexed by `field_value` alone**, so the same value under two `field_type`s
  collapses, and a NULL value is indexed under the literal key `"null"`.
- **`regex_tests` patterns are compiled once per reload with the `g` flag and shared across
  requests**, so `lastIndex` persists between uses. Consumers must use `match`/`matchAll`, which
  reset it — never repeated `.test()` or `.exec()`. The `g` flag is what makes the match *count*
  available, which `requiredMatchCount` depends on.

Infrastructure bugs that were *fixed*, none of which move a score: the undefined `reject` calls in
ss2's reload guards; `trusted-web-hosts.getAll()` returning array indices; the reloads that never
actually cleared (`bad_web_hosts`, `countries` — a deleted rule scored until restart);
`bad-web-hosts.getScore(null)` throwing; and one invalid pattern abandoning the rest of the
`regex_tests` reload.

---

## 10. Adding a lookup

1. Add the interface and row shape to `src/scoring/lookups.ts`.
2. Add `src/lookups/<name>.ts` with a pure `build*(rows)` and a `create*Lookup(db)`.
3. Register it in `src/lookups/index.ts` (`lookups`, `reloadables`) and give it a period in
   `RELOAD_MINUTES` that no other lookup already uses — the test suite asserts periods are unique.
4. Pin its behaviour in `tests/lookups.test.ts` using the fake knex helper; no database needed.
5. If it holds rules matched against message text, canonicalise them through the tokeniser at load
   time with `skipSalutations = true`.
