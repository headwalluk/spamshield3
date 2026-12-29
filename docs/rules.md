# Changing the Rules

For operators. How to correct a message that was scored wrongly, and how to add, change and remove
rules. How rules are held in memory is in [rule-lookups.md](rule-lookups.md).

A rule change is picked up when each worker next reloads that list, up to 25 minutes later. To apply
it at once, reload the app. Anything not covered by a command here is edited in the database.

## Scores

Each rule that matches adds its score. A total of 2.9 or more is spam, -0.2 or less is ham, and
anything between is neutral. Those thresholds, and the scores that don't belong to a rule, are in
`src/scoring/config.ts` ([parity.md](parity.md)).

## Reviewing messages

```sh
ss3 messages review                    # step through recent messages, acting on each
ss3 messages list --caller example.com # the same queue, as a list
ss3 messages show 1234
ss3 messages set-spam 1234             # log 6 spam events against the sender's address
ss3 messages reset-reputation 1234     # delete that address's history, for every account
ss3 messages dismiss 1234
```

The queue is the newest 100 rows of `recent_messages`, leaving out those scoring 20 or more and those
already dismissed. It holds legacy traffic only, not `/v3` classifications. Dismissals are kept in
`var/message-review.json`.

## Web hosts

```sh
ss3 bad-web-host show example.com                  # how a host is scored, and by which rule
ss3 bad-web-host add example.com --score 4
ss3 bad-web-host add example.app --partial         # every subdomain, but not example.app itself
ss3 bad-web-host score example.com 2
ss3 bad-web-host remove example.com
```

A URL or email address works in place of a host. Don't type a leading dot: `--partial` does that job.

## Phrases

```sh
ss3 bad-phrase show 'quick call'
ss3 bad-phrase add 'quick call' --score 0.8
ss3 bad-phrase score 'quick call' 0.5
```

Phrases are matched in their simplified form, so `Quick-Call!` and `quick call` are the same rule.

## Registration rules

The `registration` email and username rules are rows in `pattern_rules`, seeded with 21 rules
by migration `008`. Each rule has a target (`email` or `username`), a purpose (`spam`, which
an email allow-list suppresses, or `validity`, which it never does), a score, and examples it must
match and miss. Patterns are tested against the trimmed, lower-cased value.

```sh
ss3 pattern-rule list
ss3 pattern-rule show dotted-local-part-edge
ss3 pattern-rule test 'bot@mail.yopmail.fr'            # which enabled rules match
ss3 pattern-rule test topchecker --target username
ss3 pattern-rule add throwaway-example --target email --purpose spam \
  --pattern '@throwaway\.example$' --score 3 --description 'Throwaway domain' \
  --match bot@throwaway.example --miss person@example.com
ss3 pattern-rule score throwaway-example 2
ss3 pattern-rule disable throwaway-example
```

`add` refuses a rule whose pattern doesn't compile or that fails its own examples, and lists
every problem. Workers pick changes up within 23 minutes.

## Blocked email addresses

`blocked_emails` (migration `009`) holds addresses to score as spam on every v3 kind that carries
text: `contact-message`, `comment`, `forum-post` and `registration`. The scanner finds addresses in
the author, the fields and the body. Each blocked address found adds its score once (`email.blocked`).
The legacy `POST /message` doesn't use it.

Addresses are stored and matched normalised: lower-cased, `googlemail.com` read as `gmail.com`,
Gmail dots and `+tags` dropped, and `+tags` dropped for the main providers that support them
(Outlook, Hotmail, Live, iCloud, Proton, Fastmail). So blocking `spam.bot@gmail.com` also catches
`Spam.Bot+x@googlemail.com`. Rows don't expire.

```sh
ss3 blocked-email add spam.bot@gmail.com --note 'SEO campaign'   # score 10
ss3 blocked-email add someone@example.com --score 4
ss3 blocked-email list [--search gmail]
ss3 blocked-email show S.P.A.M.Bot@gmail.com                  # any spelling finds the row
ss3 blocked-email test 'Write to spam.bot@gmail.com today'     # which addresses are blocked
ss3 blocked-email score spam.bot@gmail.com 12
ss3 blocked-email remove spam.bot@gmail.com
```

Workers pick changes up within 24 minutes. The addresses are stored in plain text, so
operators can read the list. They are never returned by any route.

## Bad networks and datacenter ASNs

These are imported from public lists: [imported-networks.md](imported-networks.md) and
[datacenter-asns.md](datacenter-asns.md).
