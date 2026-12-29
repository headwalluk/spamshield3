# Legacy API

For clients that haven't moved to [`/v3`](api-v3.md) yet. These routes behave as Spam Shield 2 did, down
to its oddities. They will be switched off once clients have moved, so build anything new on `/v3`.

## Requests

- **Key:** send it in `X-ApiKey`, or as an `apikey` field in the body. These routes take a 32-character
  key (`ss3 api-key create --legacy`), not an `ss_` one.
- **Caller:** put the website's domain in `X-Caller`. Without it, the caller is recorded by IP address.
- **Body:** JSON or `application/x-www-form-urlencoded`, up to 100 KB. Nested form fields are read the PHP
  way: `countryRestriction[countryCodes][0]=RU`.

## Responses

Every route below except `/`, `/ping` and `/health/*` answers with a `timing` block and one named value,
sometimes with a `messages` list:

```json
{
  "timing": { "start": "2026-12-29T10:00:00.000Z", "end": "2026-12-29T10:00:00.012Z", "duration": 12, "today": "2026-12-29" },
  "account": { "callsMadeToday": 41, "callsRemaining": 9959, "dailyQuota": 10000, "isActive": true, "isUnmetered": false, "language": "en" }
}
```

An error has `error` in place of the value.

| Status | `error` | Meaning |
|---|---|---|
| 400 | varies | The request is wrong. The text says how. The `/ip` routes also answer 400, with `Internal error`, if something fails on the server |
| 401 | `No API Key specified` | The key is missing, unknown or revoked, its account is on hold, or it can't be used from this address |
| 401 | `No more API pcalls available today.` | The daily quota is used up. The spelling is part of the contract |
| 401 | `Not authorised.` | The route needs an admin account |
| 500 | varies | Something failed on the server |

The quota resets at midnight UTC.

## Routes

| Route | Needs | Value |
|---|---|---|
| `GET /` | nothing | A status page for browsers, or a short JSON banner |
| `GET /ping` | nothing | `{ "message": "pong" }` |
| `GET /status` | nothing | `status`: the version and the enabled services |
| `GET /message` | nothing | `status`: the enabled classifiers |
| `GET /account` | a key | `account`: quota and calls made today |
| `GET /message/classifier` | a key | `classifier`: every classifier, as a list |
| `GET /bad-field` | a key | `badField`: field values treated as spam |
| `GET /country` | a key | `country`: the country list |
| `GET /status/bad-countries` | a key | `countries`: up to 15 countries with recent abuse |
| `GET /ip/allow` | a key | `allowList`: every address the account allows |
| `GET /ip/allow/:groupName` | a key | `allowList`: one group of them |
| `POST /ip/allow` | a key | Allow an address |
| `POST /ip/allow/:groupName` | a key | Allow an address, in a group |
| `POST /message` | a key with calls left | `result`: score a message. Uses one call |
| `GET /ip/:ipAddress` | a key with calls left | `ipReputation`: one address. Uses one call |
| `POST /ips` | a key with calls left | `ipReputations`: several addresses |
| `POST /ip/:ipAddress` | a key with calls left | Record an event against an address |
| `POST /ip/:ipAddress/reset` | an admin key | Delete an address's history |
| `GET /bad-networks` | an admin key | `badNetworks`: blocked ranges, with credits in `networkSources` |

`GET /health/db` and `GET /health/lookups` are for monitoring: [deployment.md](deployment.md#health-checks).

### `POST /message`

| Field | Purpose |
|---|---|
| `message` | The text to score. Must be a string |
| `fields` | The form's other fields, as an object of names and values |
| `ip` | The sender's address. Without it, their reputation isn't checked |
| `countryRestriction` | `{ "mode": "block-list" or "allow-list", "countryCodes": ["RU"] }` |
| `scriptRestriction` | The most of each script to accept, from 0 to 1: `{ "nonLatin": 0.2 }`. The keys are `latin`, `cyrillic`, `bengali` and `nonLatin` |

A field named `spam-shield-hints` with the value `force-to-spam` makes the verdict spam, for a site that
already knows, such as from a honeypot.

`result` holds:

- `classification`: `score`, `description` (`Ham`, `Neutral` or `Spam`), `isHam`, `isSpam` and the two
  thresholds
- `classifiers`: what each classifier found
- `sender`: the address's country, network and reputation. `reputation.value` is `null` if it wasn't checked
- `isIpLoggingEnabled`, always `true`, and the `scriptRestriction` that was sent

The reasons, in words, are in `messages`. A spam verdict also records a `spam` event against `ip`.

### `GET /ip/:ipAddress` and `POST /ips`

`score.value` runs from 1 (trusted) down to 0. The address's country, network and flags such as
`isSpammer`, `isHardBlocked` and `trustedSource` are beside it.

`POST /ips` takes `{ "ips": ["192.0.2.1", "192.0.2.2"] }`. Repeats and anything that isn't an address are
left out of the answer without an error.

### `POST /ip/:ipAddress`

Send `{ "event": "failed-login" }`. Events are `spam`, `failed-login`, `vuln-probe`, `abuse` and
`hard-block`. The answer is `{ "message": "OK" }` with the `timing` block.

Reputation is shared, so an event lowers the address's score for every account on the instance.

### `POST /ip/allow`

Send `{ "ip": "192.0.2.1", "ttl": 3600 }`. `ttl` is in seconds, and the entry is permanent without it. A
permanent entry can't be made temporary. The group is the one in the path, or else the caller.

### `POST /ip/:ipAddress/reset`

Send `{ "event": "all" }`. It deletes the address's events for every account, can't be undone, and is
logged. Any other event is refused.
