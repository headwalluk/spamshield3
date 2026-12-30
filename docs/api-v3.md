# SpamShield API v3

The `/v3` routes classify visitor-generated content and IP addresses. A spam verdict on content
adds to a shared IP-reputation database. This reference grows as routes ship.

New to the API? Start with [Build your own client](https://spamshield.cloud/docs/api/), which goes from
getting a key to reading a verdict. This page is the full reference.

How accounts, sites and keys fit together is in [accounts-sites-and-keys.md](accounts-sites-and-keys.md).

The legacy routes (`POST /message`, `/ip/*`, `X-ApiKey`) are unchanged, and are in
[api-legacy.md](api-legacy.md).
They will be switched off once clients have moved to v3.

---

## Conventions

### Authentication

Send the key as a Bearer token:

```http
Authorization: Bearer ss_…
X-Caller: example.com
```

- **v3 accepts only `Authorization: Bearer`.** `X-ApiKey` and an `apikey` body field are
  legacy-only and ignored here.
- **Keys:** v3 accepts only `ss_` keys: `ss_` followed by 40 letters and digits. A legacy key
  (32 letters and digits) works only on the legacy routes; v3 answers it `401
invalid-credentials` with `reason: "legacy-key"`.
- **`X-Caller`** (optional) names the site the request is for. It is lower-cased, and a
  scheme, port, path and leading `www.` are removed. The CLI, mail filters and other non-site
  clients leave it out. See _Sites_, below, for how it is attributed.
- The server stores only a SHA-256 hash of each key. A lost key can't be recovered, only
  replaced.

### Scopes

Each key holds a set of scopes. A route that needs one the key lacks answers `403`.

| Scope              | Allows                                                            |
| ------------------ | ----------------------------------------------------------------- |
| `classify`         | `POST /v3/classify/*`                                             |
| `events`           | Nothing yet. Reserved for reporting events against IP addresses.  |
| `feedback`         | Nothing yet. Reserved for correcting a classification.            |
| `allow-list`       | Nothing yet. Reserved for managing allow-list entries.            |
| `fleet`            | `X-Caller` may name any site on the instance (hosting providers)  |
| `metrics`          | Nothing yet. Reserved for the key's own account's metrics.        |
| `instance-metrics` | `GET /v3/metrics`: the whole instance's daily totals             |
| `provision`        | `/v3/provisioning/*`, for a shop that sells accounts. Held alone. |

Keys created before v3 hold `classify`, `events`, `feedback` and `allow-list`.

### Account state and allowed networks

A key is refused, whatever its scopes, when its account is on hold (`403 account-on-hold`) or
blocked (`403 account-blocked`), or when it has allowed networks and the request comes from
outside them (`403 source-not-allowed`). Clients should fail open on all three.

### Sites

Every request with a valid key is attributed to a site where one can be found. Attribution
never changes a response or a score.

| Key                               | Site comes from                                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Site key** (pinned to one site) | The pin. `X-Caller` doesn't change it.                                                                                                             |
| **Account key**                   | `X-Caller`, if the account owns that domain. An unknown domain is registered under the account, up to its site limit, when the instance allows it. |
| **Fleet key** (`fleet` scope)     | `X-Caller`, matched against every site on the instance. An unknown domain is registered under the fleet account, when the instance allows it.      |

A domain belongs to one account. If `X-Caller` names a domain another account owns, the
request still works but is attributed to no site. Server names and IP addresses in
`X-Caller` are not domains and are never attributed.

### Requests and responses

- Request bodies must be `application/json`. Anything else is refused with `415`.
- Every response, success or failure, has a top-level `timing` object:
  `{ "start", "end", "duration", "today" }`. `today` is the UTC date the daily quota counts
  against.
- Responses are `Cache-Control: no-store` unless a route says otherwise.
- Text lengths and body sizes are limited. For a classify route, `GET /v3/kinds/{kind}` gives the
  limits, in `requestSchema` and `bodyLimitBytes`.

### Quota

Authenticated responses report the daily quota in headers:

```http
RateLimit-Limit: 10000
RateLimit-Remaining: 9123
RateLimit-Reset: 26515
```

`RateLimit-Reset` is the number of seconds until the quota resets at UTC midnight.
`RateLimit-Remaining` is counted as of the start of the request. Unmetered and admin accounts
get no `RateLimit-*` headers.

A metered route called with the quota used up answers `429` with `Retry-After`.

### Errors

Failures are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details, sent as
`application/problem+json`, with `timing` added:

```json
{
  "timing": { "start": "…", "end": "…", "duration": 1, "today": "2026-10-30" },
  "type": "https://spamshield.cloud/problems/insufficient-scope",
  "title": "The API key lacks the scope this route needs",
  "status": 403,
  "requiredScope": "events"
}
```

| Status | `type` ends in           | When                                                                                  |
| ------ | ------------------------ | ------------------------------------------------------------------------------------- |
| 400    | `validation`             | The request is invalid. `errors` lists the problems as `{ path, message }`.           |
| 401    | `missing-credentials`    | No `Authorization: Bearer` header. Sent with `WWW-Authenticate: Bearer`.              |
| 401    | `invalid-credentials`    | The key was refused. `reason` says why: see below.                                    |
| 403    | `insufficient-scope`     | The key lacks `requiredScope`                                                         |
| 403    | `source-not-allowed`     | The key may not be used from this address                                             |
| 403    | `account-on-hold`        | The account is on hold                                                                |
| 403    | `account-blocked`        | The account is blocked                                                                |
| 404    | `not-found`              | No such route, kind or record                                                         |
| 409    | `domain-taken`           | Provisioning: another account owns the site's domain                                  |
| 409    | `email-taken`            | Provisioning: another account has the email address                                   |
| 409    | `plan-locked`            | Provisioning: the account is on a custom plan                                         |
| 409    | `limit-reached`          | Provisioning: the account is at `limit` (`keys` or `sites`), whose `maximum` is given |
| 413    | `payload-too-large`      | The body is over the route's limit                                                    |
| 415    | `unsupported-media-type` | The body is not JSON                                                                  |
| 422    | `plan-not-provisionable` | Provisioning: no plan of that name may be applied                                     |
| 429    | `quota-exhausted`        | The daily quota is used up. See `Retry-After`.                                        |
| 429    | `provisioning-cap`       | Provisioning: today's cap for this action is reached. See `Retry-After`.              |
| 500    | `internal`               | A server fault, logged on the server                                                  |
| 503    | `unavailable`            | A dependency is down. Clients should fail open.                                       |
| 503    | `kind-disabled`          | The operator has switched this kind off. Clients should fail open.                    |

Each `type` is a link to that error's section of
[the errors page](https://spamshield.cloud/docs/api/errors/), which gives the likely cause and the fix.

**Fail open on the classify routes.** When a submission can't be checked, for any reason, let it
through and log the error: it may be a genuine enquiry or order. That covers every error above, a
timeout and no answer at all. The exception to plan for is `payload-too-large`: shorten the text and
send it again, or a sender could avoid the check with a very long message. The limit is
`bodyLimitBytes` in `GET /v3/kinds/{kind}`, and it applies to the whole request body.

The request's shape is checked before its key, so an invalid body answers `400` even when the key is
wrong too.

`invalid-credentials` always carries a `reason`, and a `detail` in English for a human:

| `reason`           | When                                                           |
| ------------------ | -------------------------------------------------------------- |
| `malformed`        | Not `ss_` followed by 40 letters and digits, nor legacy-shaped |
| `legacy-key`       | 32 letters and digits: the legacy key shape                    |
| `unknown`          | Well-formed, but no key matches                                |
| `revoked`          | The key was revoked                                            |
| `account-inactive` | The key is live, but its account isn't active                  |

The list may grow. A client should treat a `reason` it doesn't know as `unknown`.

---

## Routes

### `GET /v3/ping`

No key. Liveness only.

```json
{ "timing": { "…": "…" }, "status": "ok" }
```

### `GET /v3/capabilities`

No key. What this server is and what it can do, so a client can check a server before it has
a key.

```json
{
  "timing": { "…": "…" },
  "server": { "name": "SpamShield", "version": "3.14.0", "instance": "api.spamshield.cloud" },
  "api": { "version": "3", "deprecatedPrefixes": [] },
  "auth": { "schemes": ["bearer"], "keyUrl": "https://spamshield.cloud/my-account/api-keys/" },
  "kinds": [
    { "kind": "contact-message", "specVersion": 1, "enabled": true },
    { "kind": "comment", "specVersion": 1, "enabled": true },
    { "kind": "forum-post", "specVersion": 1, "enabled": true },
    { "kind": "registration", "specVersion": 1, "enabled": true },
    { "kind": "ip", "specVersion": 1, "enabled": true }
  ],
  "features": {
    "feedback": false,
    "events": [],
    "explain": false,
    "allowList": false,
    "metrics": true
  },
  "limits": { "ipv6BadNetworkMatching": false, "ipv6Aggregation": null }
}
```

- The response is `Cache-Control: public, max-age=3600`. It changes only when the server is
  reloaded, and a kind switched off in the meantime answers `503 kind-disabled` anyway.
- `server.name` comes from the operator's `SS3_SERVER_NAME` (default `SpamShield`).
- `server.instance` and `auth.keyUrl` come from the operator's `SS3_INSTANCE_NAME` and
  `SS3_KEY_SIGNUP_URL`, and are left out when those are not set.
- `kinds` lists every kind this build serves. One the operator has switched off
  (`SS3_DISABLED_KINDS`) is listed with `enabled: false`. A kind that is absent isn't served by
  this version at all.
- `features` and `limits` say what is and isn't available, so clients don't assume coverage.

### `GET /v3/kinds/{kind}`

No key. The spec for one kind:

| Field                          | Holds                                                                  |
| ------------------------------ | ---------------------------------------------------------------------- |
| `kind`, `title`, `description` |                                                                        |
| `specVersion`                  | Rises when optional fields or signals are added                        |
| `enabled`                      | False when the operator has switched the kind off                      |
| `requestSchema`                | The JSON Schema the route validates requests against                   |
| `signals`                      | Each signal's name, type and description                               |
| `policy`                       | The `policy` keys the kind honours                                     |
| `thresholds`                   | `{ ham, spam }` score thresholds, or null for lookup kinds             |
| `bodyLimitBytes`               | The body limit                                                         |
| `spamEvent`                    | The reputation event a spam verdict writes, or null                    |
| `guidance`                     | What `ham`, `neutral` and `spam` should mean to a client for this kind |

An unknown kind answers `404`.

### `GET /v3/account`

Any valid key. The caller's account, quota, sites and key.

```json
{
  "timing": { "…": "…" },
  "account": {
    "id": 42,
    "title": "Example Ltd",
    "isActive": true,
    "isAdmin": false,
    "quota": {
      "isLimited": true,
      "daily": 10000,
      "usedToday": 877,
      "remaining": 9123,
      "resetsInSeconds": 26515
    },
    "sites": [
      { "id": 7, "domain": "example.com", "title": "Example", "isDev": false },
      { "id": 9, "domain": "shop.example.com", "title": null, "isDev": false }
    ]
  },
  "key": {
    "id": 133,
    "hint": "ss_CVcP…wvKu",
    "scopes": ["classify", "events"],
    "site": null
  },
  "caller": {
    "domain": "example.com",
    "site": { "id": 7, "domain": "example.com" },
    "reason": "attributed"
  }
}
```

- `quota.remaining` is null for an unmetered or admin account.
- `account.sites` lists the sites the account owns. A fleet key can be attributed to sites
  it doesn't own; those aren't listed.
- `key.site` is the site a pinned key is pinned to, or null.
- `caller.domain` is the normalised `X-Caller`, or null when none was sent. `caller.site` is
  the site this request was attributed to, or null.
- `caller.reason` says why `site` is what it is. The list may grow; treat an unknown one as
  "not attributed".

  | `reason`          | When                                                                          |
  | ----------------- | ----------------------------------------------------------------------------- |
  | `attributed`      | `site` is the account's site for `X-Caller` (or, for a fleet key, any site)   |
  | `pinned`          | A site key: `site` is the key's site, whatever `X-Caller` says                |
  | `pin-missing`     | A site key whose site has been removed                                        |
  | `no-caller`       | No `X-Caller` was sent, or it was empty                                       |
  | `not-a-domain`    | `X-Caller` was a server name or an IP address                                 |
  | `not-registered`  | The account doesn't have this domain, and the server doesn't add sites itself |
  | `site-limit`      | The server would have added the site, but the account is at its site limit    |
  | `owned-elsewhere` | Another account has the domain. Which one is not said.                        |
  | `not-checked`     | Attribution didn't run, or failed                                             |

### `GET /v3/metrics`

Scope `instance-metrics`, not metered. How many events the whole instance recorded on each day, for a chart.
The operator grants the scope; keys don't have it by default.

`?days=` is how many days to return, from 1 to 400. The default is 30.

```json
{
  "timing": { "…": "…" },
  "days": [
    {
      "date": "2026-12-28",
      "events": { "spam": 120, "failedLogins": 3400, "vulnerabilityProbes": 2100, "networkAbuse": 800 }
    },
    {
      "date": "2026-12-29",
      "events": { "spam": 95, "failedLogins": 2900, "vulnerabilityProbes": 2600, "networkAbuse": 750 }
    }
  ]
}
```

- **`days`** is oldest first and holds finished days only, so the latest is normally yesterday. There are fewer
  than asked for on a new instance, and it is empty until the server has counted two days.
- A day with no events has zeros. A day that was never counted is left out.
- Days are in the server's own time zone, which may not be UTC.
- The response carries `Cache-Control: private, max-age=3600`. Fetch it on your server and cache it, so that the
  key never reaches a browser.

### `POST /v3/classify/contact-message`

Scope `classify`, metered: each call counts against the daily quota. Scores a message sent
through a contact form, using the same rules and scores as legacy `POST /message`.

```http
POST /v3/classify/contact-message
Authorization: Bearer ss_…
X-Caller: example.com
Content-Type: application/json
```

```json
{
  "reference": "cf7-48213",
  "client": { "ip": "198.51.100.23", "userAgent": "Mozilla/5.0 …" },
  "author": { "name": "Sam Smith", "email": "sam@example.org" },
  "content": { "subject": "Quote", "body": "Hello, could you send me a quote for a new website?" },
  "fields": { "company": "Acme", "field_1": { "1.3": "Sam", "1.6": "Smith" } },
  "signals": { "forceSpam": false },
  "policy": {
    "countryRestriction": { "mode": "block-list", "countryCodes": ["RU", "CN"] },
    "scriptRestriction": { "nonLatin": 0.5 }
  }
}
```

| Key                                         | Required         | Notes                                                                                                                                                                        |
| ------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content.body`                              | yes              | The message. An empty string is scored, not refused.                                                                                                                         |
| `content.subject`                           | no               |                                                                                                                                                                              |
| `author.name`, `author.email`               | no               | Scored with the fields, as legacy scores the form's own name and email fields                                                                                                |
| `client.ip`                                 | strongly advised | The visitor's address. Without it the IP reputation check, the heaviest, doesn't run.                                                                                        |
| `client.userAgent`, `client.acceptLanguage` | no               | Stored with the classification. Not scored yet.                                                                                                                              |
| `fields`                                    | no               | The form's other fields. Values are strings, numbers, booleans or null, or one level of array or object of those (compound fields such as Gravity Forms' Name). At most 100. |
| `signals.forceSpam`                         | no               | `true` when the site already knows it is spam, for example from a honeypot. Forces a spam verdict.                                                                           |
| `policy.countryRestriction`                 | no               | `mode` is `block-list` or `allow-list`; `countryCodes` are ISO 3166 alpha-2 codes, upper case                                                                                |
| `policy.scriptRestriction`                  | no               | A share (0 to 1) for any of `latin`, `cyrillic`, `bengali` and `nonLatin`. A message with that share or more of those characters scores +4.                                  |
| `reference`                                 | no               | The caller's own id for the message, up to 128 characters. Echoed back.                                                                                                      |

- **Types are strict.** `"0.5"` is not a number and `"true"` is not a boolean; either answers
  `400`, which lists every problem in the body at once.
- **Unknown keys are ignored**, and each one is named in `notes`. A key from the design that
  this server doesn't use yet, such as `signals.honeypotTriggered`, is reported the same way.
- **The legacy hints field is ignored.** A `spam-shield-hints` field in `fields` is dropped,
  with a note. Send `signals.forceSpam` instead.
- **`X-Caller` matters here**, for a site key too. Links to exactly that domain, with or without
  `www.`, cost nothing, as on legacy. Its other subdomains aren't included. Without `X-Caller`, only
  links to hosts the server's operator trusts are free.

```json
{
  "timing": { "…": "…" },
  "classification": {
    "id": "01M6YFGKRW9TZ8XR539T73C76J",
    "kind": "contact-message",
    "reference": "cf7-48213",
    "verdict": "ham",
    "score": -0.3,
    "thresholds": { "ham": -0.2, "spam": 2.9 },
    "reasons": [
      { "code": "content.phrases", "score": -0.1, "message": "Contains no phrases common in spam" },
      { "code": "content.words", "score": -0.1, "message": "Its words make spam less likely" },
      {
        "code": "content.links",
        "score": -0.1,
        "message": "Contains no links to suspicious web hosts"
      }
    ],
    "engine": { "version": "3.5.0", "profile": "contact-message@1" }
  },
  "client": {
    "ip": "198.51.100.23",
    "country": "GB",
    "countryName": "United Kingdom",
    "continentName": "Europe",
    "isHeavySpammer": false,
    "isSpammer": false,
    "isDataCenter": false,
    "isAlwaysAllowed": false,
    "isHardBlocked": false,
    "isBadNetwork": false,
    "trustedSource": null,
    "asn": 5089,
    "asnOrg": "Virgin Media Limited",
    "reputation": { "value": 0.95, "description": "Neutral", "isOk": true }
  },
  "notes": []
}
```

- **Act on `verdict`.** `ham` means deliver. `neutral` means deliver, flagged. `spam` means
  reject or file as spam. `score` and `reasons` explain the verdict; the thresholds come with
  every response, so don't hard-code them.
- `classification.id` is a ULID. It identifies the stored classification, and the feedback
  route will use it.
- `reasons` lists each check that moved the score, by category. It never says which rule
  matched or what text matched it. The codes are `content.sanity`, `content.phrases`,
  `content.opening-phrase`, `content.words`, `content.known-message`, `content.links`,
  `content.patterns`, `author.email`, `fields.known-value`, `client.reputation`,
  `signals.force-spam` and `email.blocked`. The scores add up to `score`.
- More codes may be added. A client should accept one it doesn't know.
- `email.blocked` means the request contains an email address the operator has blocked: in `author.email`, a field or the body. Case is ignored, and so are
  `+tags` at the large mail providers and dots at Gmail. Each blocked address adds
  its score once (10 by default), which is enough on its own for `spam`. It applies to every v3
  kind that carries text, and never to the legacy `POST /message`.
- A reason with a negative score lowered the score: the check found the message clean, and its
  `message` says so. Phrases, words and links each give a small credit (-0.1) when they find
  nothing, so an ordinary message usually lists all three.
- `client` is the IP profile, or null when no `client.ip` was sent. It has the same facts as
  legacy's `sender`, except that `reputation.isOk` is `false` for a bad network (legacy says
  `true`).
- A spam verdict records a `spam` event against `client.ip` in the shared reputation
  database, as legacy does. Private, loopback, reserved and trusted-provider addresses are
  never recorded.
- The server stores each classification, **including the request as sent**, which is personal
  data: names, email addresses, IP addresses and message text. After a while (30 days by default)
  the personal data is replaced with hashes. For an account that has opted out, that happens before
  it is stored. Keys that look like passwords are never stored. See [privacy.md](privacy.md).
- `503 kind-disabled` means the operator has switched this kind off. Clients should fail open.

### `POST /v3/classify/comment`

Scope `classify`, metered. A public reply to a post on a website. Scored by the same rules as
`contact-message`: a plain-text comment scores exactly what the same text scores as a contact
message. The response has the same shape, with `kind: "comment"` and profile `comment@1`.

```json
{
  "reference": "wp-comment-48213",
  "client": { "ip": "198.51.100.23", "userAgent": "Mozilla/5.0 …" },
  "author": { "name": "Sam Smith", "email": "sam@example.org", "url": "https://sam.example" },
  "content": { "body": "<p>Thanks, this fixed it for me.</p>", "format": "html" },
  "context": {
    "postUrl": "https://example.com/fixing-it",
    "postTitle": "Fixing it",
    "parentId": 48190
  },
  "signals": { "isLoggedIn": false, "priorApprovedCount": 2 },
  "policy": { "allowLinks": false }
}
```

| Key                                                                                                     | Required | Notes                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `content.body`                                                                                          | yes      | The comment                                                                                                                                                                                            |
| `content.format`                                                                                        | no       | `text` (the default), `html` or `markdown`. Markup is reduced to its text, and every link target is scored, including an `href` whose target isn't in the text.                                        |
| `author.name`, `author.email`, `author.url`                                                             | no       | Scored with the fields. A link in `author.url` costs what a link in the body costs.                                                                                                                    |
| `context.postUrl`, `context.postTitle`, `context.parentId`                                              | no       | Where the comment was posted. Stored, not scored. `parentId` is a string or an integer.                                                                                                                |
| `signals.forceSpam`                                                                                     | no       | As `contact-message`                                                                                                                                                                                   |
| `signals.isLoggedIn`, `signals.priorApprovedCount`, `signals.accountAgeDays`, `signals.secondsToSubmit` | no       | Stored with the classification, **not scored yet**. Send them now: a later profile will score them from what they turn out to be worth.                                                                |
| `policy.allowLinks`                                                                                     | no       | `true` for a site that welcomes links. A link to an unlisted host in the body then costs nothing. Known spam hosts, likely URL shorteners and links in the fields (`author.url` included) still score. |
| `policy.countryRestriction`, `policy.scriptRestriction`                                                 | no       | As `contact-message`                                                                                                                                                                                   |
| `client`, `fields`, `reference`                                                                         | no       | As `contact-message`                                                                                                                                                                                   |

- **Guidance:** `ham` means publish, `neutral` means hold for moderation, `spam` means reject
  or file as spam.
- A spam verdict records a `spam` event, as `contact-message` does.

### `POST /v3/classify/forum-post`

Scope `classify`, metered. A forum topic or reply. Everything `comment` takes, plus:

| Key                                                                           | Required | Notes                                                                      |
| ----------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------- |
| `content.title`                                                               | no       | The topic title. Scored with the fields, so links and phrases in it count. |
| `content.format`                                                              | no       | Adds `bbcode`. `[url=…]` targets are scored.                               |
| `context.forum`, `context.threadId`, `context.isNewThread`, `context.postUrl` | no       | Stored, not scored. `threadId` is a string or an integer.                  |

`context.postTitle` and `context.parentId` belong to `comment` and are noted as ignored here.
The profile is `forum-post@1`, and the guidance is as `comment`.

### `POST /v3/classify/registration`

Scope `classify`, metered. A new user account being created: a WordPress registration, or
WooCommerce checkout with an account. It is scored on the email address, the client IP and the
username by `registration@1`, a port of ss2's registration checks. It does not use the message rules.
**Never send a password.**

```json
{
  "reference": "wp-user-1093",
  "client": { "ip": "198.51.100.23", "userAgent": "Mozilla/5.0 …" },
  "author": {
    "email": "sam@example.org",
    "username": "samsmith",
    "firstName": "Sam",
    "lastName": "Smith"
  },
  "fields": { "billing_company": "Acme" },
  "signals": { "forceSpam": false },
  "policy": {
    "countryRestriction": { "mode": "allow-list", "countryCodes": ["GB", "IE"] },
    "blockDataCenters": false,
    "emailAllowList": [".ac.uk", ".nhs.uk"]
  }
}
```

| Key                                                                                           | Required | Notes                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client.ip`                                                                                   | **yes**  | The registrant's device. A private or loopback address has no reputation or country, and gets a note.                                                                                                                                                                                                                                            |
| `author.email`                                                                                | **yes**  | One `@` with text on both sides, no spaces inside, 254 characters at most. Trimmed and lower-cased. An address that can't receive mail, such as `a.b.@example.com`, is accepted and scored rather than refused.                                                                                                                                  |
| `author.username`                                                                             | no       | Tested against the username rules and the known bad values. Login-named `fields` (`user_login`, `username`, `account_username`, `user_name`, `login`) are tested against the username rules too.                                                                                                                                                 |
| `author.firstName`, `author.lastName`, `author.displayName`, `author.phone`, `author.website` | no       | Stored, **not scored** by `registration@1`.                                                                                                                                                                                                                                                                                                      |
| `fields`                                                                                      | no       | The rest of the form. Values are checked against the known bad values (`fields.known-value`).                                                                                                                                                                                                                                                    |
| `signals.forceSpam`                                                                           | no       | As `contact-message`: forces spam (+100)                                                                                                                                                                                                                                                                                                         |
| `policy.countryRestriction`                                                                   | no       | As `contact-message` (+100), except that in `allow-list` mode an address whose country isn't known is refused too. In `block-list` mode an email domain under a blocked country's TLD also scores (+5). Not applied to a private client address.                                                                                                 |
| `policy.blockDataCenters`                                                                     | no       | `true` to refuse data-centre addresses: +10 on top of the +1 every data-centre address scores. VPNs, iCloud Private Relay and cloud desktops count as data centres.                                                                                                                                                                              |
| `policy.emailAllowList`                                                                       | no       | Up to 100 email domain suffixes, such as `.ac.uk`, matched literally with "ends with". An allow-listed address skips the spam patterns and the email heuristics. It still scores if it can't receive mail, and the IP, country, field, username and signal checks still count. Empty entries and entries containing `@` are ignored with a note. |

Thresholds are **ham ≤ 0.0, spam ≥ 2.9**, not the message thresholds. Each check that moved the
score is one reason:

| Code                      | Check                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `author.email`            | The highest matching email rule: a spam pattern, or `The email address cannot receive mail`                            |
| `author.email-heuristics` | `%` and `&` in the local part, the domain's reputation, a blocked country's TLD                                        |
| `client.reputation`       | Spammer (+3.2) or heavy spammer (+100), hard-blocked (+100), reputation ≤ 0.45 (+50), data centre, country restriction |
| `fields.known-value`      | Known bad values in `fields` and `author.username`                                                                     |
| `author.username`         | The highest matching username rule                                                                                     |
| `signals.force-spam`      | `signals.forceSpam`                                                                                                    |
| `email.blocked`           | An operator-blocked address in `author.email`, `author.username` or `fields`; the email allow-list doesn't suppress it |

The response has the usual envelope, with `kind: "registration"` and profile `registration@1`,
plus one block after `client`:

```json
"emailAddress": { "isAllowListed": true }
```

- **Guidance:** `ham` means create the account. `neutral` means create it but verify the
  email address or hold it for approval. `spam` means refuse it.
- A spam verdict records a `spam` event, as `contact-message` does. A private, loopback or
  trusted-provider address never gets one.
- **Passwords.** No schema has a password key. On every classify route that stores the request (all but `ip`), any key containing
  `pass` (`user_pass`, `password`, `pass1`) is left out of the stored request, at any depth, with
  the note `Not stored: fields.user_pass, a key containing "pass"`. Its value is kept out of the
  stored rule-level detail too. `registration` doesn't score
  them either.
- Operators manage the email and username rules with `ss3 pattern-rule`: see [cli.md](cli.md).

### `POST /v3/classify/ip`

Scope `classify`, metered: **each distinct address counts as one call**. The reputation of one
address, or of up to 100. A POST, so addresses stay out of access logs.

```json
{ "ip": "198.51.100.23" }
```

```json
{
  "timing": { "…": "…" },
  "classification": {
    "id": null,
    "kind": "ip",
    "reference": null,
    "verdict": "neutral",
    "score": null,
    "thresholds": null,
    "reasons": [
      { "code": "client.spammer", "score": null, "message": "The address has sent spam recently" }
    ],
    "engine": { "version": "3.6.0", "profile": "ip@1" }
  },
  "ip": { "ip": "198.51.100.23", "country": "GB", "…": "the IP profile, as `client`" },
  "notes": []
}
```

- **`reference`** is optional: the caller's own id for the lookup, up to 128 characters. It is
  echoed in every result.
- **Unknown keys are ignored**, and on this route they aren't named in `notes`.
- **A batch** is `{ "ips": [ … ] }`, with 1 to 100 addresses. It answers
  `{ timing, results: [{ classification, ip }], notes }` in request order. A repeated
  address is looked up and metered once. Send exactly one of `ip` and `ips`.
- **A batch must fit in today's remaining calls.** One with more distinct addresses than
  `RateLimit-Remaining` answers `429 quota-exhausted` with `Retry-After`, and nothing is
  looked up or metered. Send a smaller batch.
- **The verdict:** the first of these that applies.
  1. An address in a bad network is `spam`, even one that is trusted or allow-listed.
  2. An address of a trusted provider, or on the account's allow list, is `ham`. Events recorded
     against it, hard blocks included, aren't counted.
  3. A hard-blocked address or a heavy spammer is `spam`.
  4. A spammer, or an address with a poor reputation, is `neutral`.
  5. Anything else is `ham`.
- **Reasons** name the facts behind the verdict: `client.hard-blocked`, `client.trusted`,
  `client.heavy-spammer`, `client.bad-network`, `client.spammer` and `client.reputation`. An
  address in a bad network is usually reported as `client.hard-blocked`, and an allow-listed one as
  `client.trusted`; `ip.isBadNetwork` and `ip.trustedSource` tell them apart. Their
  `score` is always null, and so are `classification.score` and `thresholds`: the number is
  `ip.reputation.value`, where 1.0 is trusted.
- **Nothing is stored** and nothing is recorded against the address, so `id` is null.
- The response carries `Cache-Control: private, max-age=300`.
- **Guidance:** `ham` means allow, `neutral` means allow and watch, `spam` means refuse or
  challenge.

### Provisioning

For a shop that sells accounts, such as `spamshield.cloud`. Every route needs a key with the
`provision` scope. `{ref}` is the shop's own reference for the customer (1–64 letters, digits,
`.`, `_`, `:` or `-`), and a provisioner sees only its own accounts: any other `{ref}` is a
`404`. Each response that returns an account has this shape:

```json
{
  "timing": { "…": "…" },
  "ref": "cust-1042",
  "id": 9120,
  "email": "owner@example.com",
  "name": "Example Ltd",
  "plan": { "name": "agency", "title": "Agency", "isCustom": false },
  "limits": { "dailyQuota": 250, "maxSites": 100, "maxKeys": 100 },
  "state": "active",
  "isSuspended": false,
  "usage": { "today": "2026-11-08", "usedToday": 37 },
  "sites": [{ "id": 7, "domain": "example.com" }],
  "keys": [
    {
      "id": 133,
      "hint": "ss_CVcP…wvKu",
      "mode": "website",
      "label": "example.com",
      "site": { "id": 7, "domain": "example.com" },
      "allowedNetworks": [],
      "isLegacy": false
    }
  ]
}
```

- `plan.isCustom` is true for an account the operator set up by hand. Its plan can't be changed
  here, but it can still be put on hold.
- `isSuspended` is true when the operator has deactivated or blocked the account. The shop can't
  change it.
- `keys` lists active keys only, never their values.
- **Validation is looser here than on the classify routes.** Unknown keys are dropped without a
  note, a value of the wrong type is converted where it can be, and a `400` may list only the first
  problem.

| Route                                              | Body                               | Does                                                                                                                     |
| -------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /v3/provisioning/plans`                       | —                                  | `{ plans: [{ name, title, dailyQuota, maxSites, maxKeys }] }`, the plans the shop may apply                              |
| `GET /v3/provisioning/accounts/{ref}`              | —                                  | The account                                                                                                              |
| `PUT /v3/provisioning/accounts/{ref}`              | `{ email, name?, plan }`           | Creates the account (`201`), or updates the fields given (`200`). `email` and `plan` are required to create. Idempotent. |
| `PUT /v3/provisioning/accounts/{ref}/state`        | `{ state: "active" \| "on-hold" }` | Puts the account on hold, or makes it active                                                                             |
| `POST /v3/provisioning/accounts/{ref}/keys`        | See below                          | Mints a key (`201`). The response is the only place its value ever appears.                                              |
| `PATCH /v3/provisioning/accounts/{ref}/keys/{id}`  | `{ label?, allowedNetworks? }`     | Re-labels a key, or replaces its networks (`[]` allows anywhere): `{ key: { …key } }`                                    |
| `DELETE /v3/provisioning/accounts/{ref}/keys/{id}` | —                                  | Revokes a key: `{ revoked: { …key } }`                                                                                   |

Minting takes:

| Field             | Meaning                                                                                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mode`            | `website`: a key pinned to the site at `url`. `custom`: an unpinned key, for scripts or for several sites that each send `X-Caller`.                                     |
| `url`             | `website` only: the site's front page. Its domain becomes a site on the account, unless the account already has it. Another account's domain answers `409 domain-taken`. |
| `label`           | Required for `custom`; defaults to the domain for `website`. At most 100 characters.                                                                                     |
| `legacy`          | `true` mints a 32-character key for the legacy `X-ApiKey` routes, which v3 refuses. The current WordPress plugin needs this; the v3 plugin needs an `ss_` key.           |
| `allowedNetworks` | Addresses or CIDRs the key may be used from. Absent or empty means anywhere. At most 20.                                                                                 |

The response is `{ key: { …key, value } }`. Keys get the `classify`, `events`, `feedback` and
`allow-list` scopes. Nothing can be minted while the account is on
hold (`403 account-on-hold`) or suspended (`403 account-blocked`).
