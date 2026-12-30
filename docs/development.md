# Development

For anyone changing the code. Install it first: [getting-started.md](getting-started.md).

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Run the server, restarting on changes |
| `npm run cli -- <command>` | Run the CLI from source, as `./bin/ss3` does |
| `npm run validate` | Formatting, types, lint and tests. Run it before calling anything finished |
| `npm test` | Tests only |
| `npm run format` | Fix the formatting |
| `npm run build` | Compile to `dist/` |

A change to scoring, or to anything scoring uses, needs the checks in [parity.md](parity.md) as well.

## Layout

| Path | Holds |
|---|---|
| `src/server.ts` | Start-up: load the rules, build the app, listen, shut down |
| `src/app.ts` | Builds the Fastify app without listening, so tests can call it directly |
| `src/config.ts` | The only code that reads `.env` or the environment |
| `src/v3/` | The `/v3` routes, their schemas and errors |
| `src/http/` | The legacy routes, their access tiers and response format |
| `src/scoring/` | The scorer and its eleven classifiers. No database or network access |
| `src/reputation/` | IP reputation, event logging, GeoIP and trusted networks |
| `src/lookups/` | The rule lists held in memory |
| `src/provisioning/`, `src/sites/`, `src/auth/` | Accounts sold by a shop, websites, and keys |
| `src/blocklist/`, `src/networks/`, `src/asns/`, `src/imports/` | The exported blocklist and the imported lists |
| `src/metrics/` | The daily totals behind `GET /v3/metrics` |
| `src/db/` | Migrations and retention |
| `src/cli/`, `src/admin/` | The `ss3` commands, and the message review and rule edits behind them |
| `src/parity/`, `tools/parity/` | Checks against SpamShield 2 |
| `tools/eslint-plugin-house/` | The project's own lint rules |

## How a message is scored

1. The route checks the key and quota, and turns the request into the scorer's input.
2. The tokeniser produces the simplified forms of the text that rules are matched against.
3. The classifiers each return a score. One of them asks for the sender's reputation.
4. The scores are added up, and the total becomes ham, neutral or spam.
5. The route stores the result, counts the call, and records a spam event against the sender if needed.

The scorer and the reputation arithmetic get everything they need as arguments. That keeps them testable
without a database, so keep queries out of them.

The two route families share the scorer, the reputation engine and the database, but not their request
handling. Checks that only `/v3` has run after the shared scorer, so the legacy score can't change.

## Rules of the code

- **Reputation is shared by every account.** Anything that writes to `ip_log` affects them all.
- **Each route states who may call it:** `ROUTE_TIERS` in `src/http/guards.ts` and `V3_ROUTE_ACCESS` in
  `src/v3/auth.ts`. Tests check both.
- **Scheduled work that must run once** runs only on the first PM2 worker (`config.workerIndex` is 0).
  Reloading the rules is the exception: every worker does it, because each has its own copy.
- **Migrations only add,** so the previous release keeps working during a reload. They must run on a new
  database and on one that came from SpamShield 2 ([parity.md](parity.md#schema)).
- **A setting, command or legacy route is documented in the same change.** `tests/docs.test.ts` checks it.

## Comments

A comment says how the code works, in four lines or fewer. Why it is that way belongs in `docs/`, and the
comment points there. `⚠` marks something that would go wrong without any error if it were changed.

## Tests

Jest, in `tests/`. Databases, GeoIP and the clock's effects are behind interfaces, so tests pass in fakes
and almost none need a real service. Test data is invented: use `example.com`, `.example` and the
documentation address ranges, never a real message or person.

## Runtime dependencies

| Package | Why it is here |
|---|---|
| `fastify`, `@fastify/formbody` | The web server, and form-encoded bodies for legacy clients |
| `qs` | Nested form fields, parsed as SpamShield 2 did. Goes when the legacy routes do |
| `ajv` | Lists every problem in a `/v3` request, not just the first |
| `knex`, `mysql2` | Queries and migrations |
| `ipaddr.js` | Parsing and comparing IP addresses and ranges |
| `@maxmind/geoip2-node` | Reading the GeoLite2 files |
| `@headwall/trusted-network-providers` | The published address ranges of search engines and other trusted services |
| `node-cron` | Rule reloads on a clock schedule |
| `normalize-strings` | Turns lookalike letters into plain ones. Replacing it would change scores |
| `commander` | The CLI's arguments, help and subcommands |

`tsx` is a development dependency, but `./bin/ss3` uses it in production too. That way the CLI needs no
build step.
