# Daily Activity Totals

For operators and developers. How many spam messages, failed logins, vulnerability probes and network abuse
events the instance recorded each day. `GET /v3/metrics` ([api-v3.md](api-v3.md)) serves them, for example to draw
a chart on a website.

**Code:** `src/metrics/daily-events.ts`, `src/v3/routes/metrics.ts`, `src/cli/commands/metrics.ts`. Tests:
`tests/metrics.test.ts`.

## Where they come from

`ss3 metrics refresh` counts `ip_log` into `daily_event_totals`, one row a day. `ss3 blocklist update` does the
same before it purges old events, so the usual cron job ([deployment.md](deployment.md)) keeps the totals current
and nothing else needs scheduling.

- **The first run** goes back as far as `ip_log` is complete: 45 days, with the default retention settings
- **Later runs** count from the latest day stored, which may have been unfinished, up to today
- **A day keeps the highest count it has had.** Purges and reputation resets delete events, and must not
  change the past. Running the refresh twice is harmless
- **If the job stops** for longer than events are kept, the days in between are missing, not zero

The totals are never purged. They hold no addresses, accounts or sites.

## Which days are returned

The latest day stored is always left out, because it may still be filling up. It is returned once a refresh has
run on a later day.

Days are the database server's own, like the times in `ip_log`. They are not always UTC days.

## Why a table

Counting 45 days of `ip_log` takes about a second on a busy instance. The table avoids doing that per request,
and keeps the totals after the events themselves have been deleted.

## Giving a website access

The `instance-metrics` scope covers the whole instance, so only the operator can grant it:

```bash
./bin/ss3 api-key scopes 133 --add instance-metrics
```
