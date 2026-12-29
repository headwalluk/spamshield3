# Spam Shield 3

Repository: public

An API that scores contact forms, comments, forum posts and registrations as ham, neutral or spam, and
keeps a reputation for IP addresses. Anyone can run an instance.

House style: the headwall-node-ts skill, where it is installed. The rules that matter here are repeated
below, so this file is enough without it.

## Commands

- `npm run validate`: formatting, types, lint and tests. Must pass before work is called done
- `npm run build`: compile to `dist/`
- `./bin/ss3`: the admin CLI (`docs/cli.md`)

Don't start the server or stop processes. Tests send requests with `app.inject()`, which needs no port.

## Architecture

`docs/development.md` has the layout, the path of a message through the code, and what each dependency is for.
In short:

- `src/v3/` is the current API, and `src/http/` the legacy one. They share the scorer, the reputation
  engine and the database
- `src/scoring/` is pure: no database, network or environment. Rules and reputation are passed in
- `src/lookups/` holds the rules in memory. Each PM2 worker has its own copy and reloads it on a timer
- `src/config.ts` is the only file that reads `.env` or the environment

## High-impact code

- **Scoring.** Nothing may move the score that an existing contact form gets, even where the code looks wrong.
  Read `docs/parity.md` before touching `src/scoring/`, `src/lookups/` or `src/reputation/`
- **`ip_log`.** Reputation is shared by every account, so a write affects them all
- **Who may call what.** `ROUTE_TIERS` in `src/http/guards.ts`, and `V3_ROUTE_ACCESS` in `src/v3/auth.ts`
- **Contracts.** The legacy responses, including their key order (`docs/api-legacy.md`), and `/v3`
  (`docs/api-v3.md`)
- **Trusted networks.** An empty list looks like an ordinary answer. Failing to load the built-in
  list must stop start-up. The operator's own hosts are retried, and the blocklist isn't rebuilt without them

## Rules

### Code

- Full, descriptive names, never a single character, in any language and in shell scripts too
- Return at the top of a function or at its end, never from inside a loop. Set the result and `break`
- Never discard a caught error: rethrow it, or log it with enough to trace it
- No `any`, no `enum`, and named exports only
- Log through the project's logger. In the CLI, results go to stdout and everything else to stderr
- Set `process.exitCode` in the CLI; never call `process.exit()`
- Comments say how the code works, in four lines or fewer. Reasons go in `docs/`

### Data and settings

- No SQL `ENUM`: use a lookup table or flags. Score columns use `specificType('score', 'float')`
- Migrations only add, and must run both on a new database and on one from Spam Shield 2
- Build any map keyed by text from a request with `emptyRuleMap()`, never `{}`
- A new setting goes in `src/config.ts`, `.env.sample` and `docs/configuration.md` together. A secret never
  has a default

### Repository

- No real names, addresses, messages, customers or servers in any tracked file. Use `example.com`, `.example`
  and the documentation address ranges
- Never print or commit anything from `.env` or `.env.test`
- Payloads for the parity tools hold personal data. They stay in `var/`, which git ignores
- Document a new command, setting or legacy route in the same change: `tests/docs.test.ts` checks
- Few dependencies. Prefer `node:` built-ins or a small local function, and record why a new package is needed in
  `docs/development.md`
- Commit or push only when asked

## Testing

Tests in `tests/` run without a database. A change to scoring, or anything it uses, also needs:

- the legacy snapshot, identical before and after
- the `/v3` comparison, with no differences

Both are in `docs/parity.md` (*Checking a change*).

## Releasing

1. **Dependencies.** Run `npm outdated` and `npm audit`. `npm audit --omit=dev` must be clean, or the changelog
   says why not. A new version must be at least a week old, including indirect ones; `@headwall/*` is exempt.
2. **Checks.** `npm run validate` and `npm run build`, with the two parity checks if scoring could be affected.
3. **Version.** `npm version X.Y.Z --no-git-tag-version`.
4. **Changelog.** Turn `[Unreleased]` into `## [X.Y.Z] - YYYY-MM-DD`. Put anything needed to deploy it first.
5. **Commit.** `Release X.Y.Z: <summary>`. The maintainer deploys, following `docs/deployment.md`.
