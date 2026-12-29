# Deployment

For operators. Install it first: [getting-started.md](getting-started.md).

## PM2

```bash
cp ecosystem.config.example.cjs ecosystem.config.cjs   # then adjust it
npm run build
pm2 start ecosystem.config.cjs && pm2 save
```

The example runs four workers on one port. Each holds its own copy of the rules and reloads them at a
different moment ([rule-lookups.md](rule-lookups.md)). Logs go to
`~/.pm2/logs/spamshield3-out.log` and `spamshield3-error.log`.

The server runs from `dist/`. `./bin/ss3` runs the TypeScript source, so it needs no build, but it does
need `src/` and the development dependencies: install with `npm ci`, not `npm ci --omit=dev`.

## In front of it

Put a web server with TLS in front, and set `SS3_HOST=127.0.0.1` so nothing can go round it. If any key
is restricted to [allowed networks](accounts-sites-and-keys.md#allowed-networks), set
`SS3_TRUSTED_PROXIES` and `SS3_CLIENT_IP_HEADER` too.

`/health/db` and `/health/lookups` need no key. Block them at the proxy if only your own monitoring
should see them.

## Cron

The blocklist job also purges old data, so it is needed even if nothing uses the blocklist:

```
0 4 * * *          /path/to/spamshield3/bin/update-blocklist.sh --daily >> /var/log/spamshield-blocklist.log 2>&1
0 0,2,6-22/2 * * * /path/to/spamshield3/bin/update-blocklist.sh >> /var/log/spamshield-blocklist.log 2>&1
```

- `--daily` also imports the [Spamhaus DROP ranges](imported-networks.md) and the
  [datacenter ASNs](datacenter-asns.md). Their publishers ask for no more than one download a day.
- `BLOCKLIST_DIR` must match `SS3_BLOCKLIST_DIR`. The script's own default is `/var/local/spamshield`.
- `WP_SITE_DIR` is optional: a WordPress site whose cached blocklist time is cleared after each run.

To purge without building a blocklist, run `ss3 db clean` instead.

## Health checks

| Route | Answers |
|---|---|
| `GET /ping` | 200 if the process is up. Touches nothing else |
| `GET /health/db` | 200 if the database answers, 503 if not. The log has the reason |
| `GET /health/lookups` | How many rules this worker holds. If a list that had rules drops to 0, spam is getting through |

The server doesn't start if its settings are wrong, the rules or trusted networks can't be loaded, or
the database is missing something. It prints what to fix and exits with code 78, or code 1 for anything
unexpected.

## Upgrading

Read the release's entry in [CHANGELOG.md](../CHANGELOG.md) first. Anything needed beyond these steps is
at the top of it.

```bash
./bin/ss3 db backup
git pull
npm ci
npm run build
./bin/ss3 db migrate
pm2 reload spamshield3
```

Keep that order. The new code may need the new tables, and migrations only add to the database, so the
old code keeps working until the reload.

## Undoing a release

1. Check out the previous version, then `npm ci`, `npm run build` and `pm2 reload spamshield3`.
2. Only if the changelog says so, undo its migrations: `./bin/ss3 db rollback`.

Always go back to the old code before the old tables.

## Backups

```bash
./bin/ss3 db backup                                # a compressed dump in SS3_BACKUP_DIR
./bin/ss3 db list
./bin/ss3 db restore var/backups/<file>.sql.gz     # replaces every table, after asking
```

Backups hold personal data and aren't deleted for you. Only the user who ran the command can read a new one.
Files made by 3.12.1 or earlier may be open to other users: `chmod 600 var/backups/*.sql.gz`. Copy backups off
the machine, and remove old ones.
