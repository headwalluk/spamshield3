# Deployment

For operators. Install it first: [getting-started.md](getting-started.md). Then keep it running with
[PM2](#pm2) or [systemd](#systemd).

The server runs from `dist/`. `./bin/ss3` runs the TypeScript source, so it needs no build, but it does
need `src/` and the development dependencies: install with `npm ci`, not `npm ci --omit=dev`.

## PM2

```bash
cp ecosystem.config.example.cjs ecosystem.config.cjs   # then adjust it
npm run build
pm2 start ecosystem.config.cjs && pm2 save
```

The example runs four workers on one port. Each holds its own copy of the rules and reloads them at a
different moment ([rule-lookups.md](rule-lookups.md)). Logs go to
`~/.pm2/logs/spamshield3-out.log` and `spamshield3-error.log`.

## systemd

Use this instead of PM2, not as well as it. Save it as `/etc/systemd/system/spamshield3.service`:

```ini
[Unit]
Description=SpamShield 3
Wants=network-online.target
After=network-online.target mariadb.service
StartLimitIntervalSec=0

[Service]
Type=exec
User=spamshield
WorkingDirectory=/opt/spamshield3
ExecStart=/usr/bin/node dist/server.js
Restart=on-failure
RestartSec=10
TimeoutStopSec=15
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only

[Install]
WantedBy=multi-user.target
```

Change these to suit your server:

- **`User`** must own the checkout and its `.env`, which has to be mode 600. Run `ss3` and the cron jobs as the
  same user. Don't use root.
- **`WorkingDirectory`** is the checkout.
- **`ExecStart`** needs the full path to Node.js 22 or later: `readlink -f "$(command -v node)"` prints it.
- **`mariadb.service`** makes a database on the same machine start first. For MySQL it is usually `mysql.service`.

Don't add `EnvironmentFile`. The server reads `.env` itself, and systemd reads some characters differently.

Then build and start it:

```bash
npm run build
sudo systemctl daemon-reload
sudo systemctl enable --now spamshield3
curl http://127.0.0.1:5041/health/db
```

`systemctl` returns before the server is ready, so check the health route rather than relying on it. If the
server can't start, it logs what to fix and systemd tries again every 10 seconds. That also covers a database
that comes up late.

Read the logs with `sudo journalctl -u spamshield3 -f`.

### Restarting

```bash
sudo systemctl restart spamshield3
```

**The API stops answering until the new process has loaded the rules**, usually for a second or two. PM2's reload
avoids that, and so does running several processes.

### Several processes

One process is enough to start with. Run more to use more CPU cores, or to restart without a gap. Allow about
200 MB of memory for each.

PM2 lets its workers share one port. Under systemd each process needs its own, with the web server in front
sharing requests between them. Save the same unit as `/etc/systemd/system/spamshield3@.service`, and add this line
under `[Service]`:

```ini
Environment=SS3_PORT=505%i NODE_APP_INSTANCE=%i
```

`%i` is the number after the `@`, so this starts four processes on ports 5050 to 5053. Number them from 0:
`NODE_APP_INSTANCE` also staggers their [rule reloads](rule-lookups.md).

```bash
sudo systemctl disable --now spamshield3        # if the single one was running
sudo systemctl daemon-reload
sudo systemctl enable --now spamshield3@{0..3}
```

In nginx, list all four:

```nginx
upstream spamshield3 {
    server 127.0.0.1:5050;
    server 127.0.0.1:5051;
    server 127.0.0.1:5052;
    server 127.0.0.1:5053;
}
```

Restart them one at a time, waiting for each to answer:

```bash
for INSTANCE in 0 1 2 3; do
  sudo systemctl restart "spamshield3@${INSTANCE}"
  curl -fsS --retry 30 --retry-connrefused --retry-delay 1 "http://127.0.0.1:505${INSTANCE}/ping" || break
done
```

## In front of it

Put a web server with TLS in front, and set `SS3_HOST=127.0.0.1` so nothing can go round it. If any key
is restricted to [allowed networks](accounts-sites-and-keys.md#allowed-networks), set
`SS3_TRUSTED_PROXIES` and `SS3_CLIENT_IP_HEADER` too.

`/health/db` and `/health/lookups` need no key. Block them at the proxy if only your own monitoring
should see them.

## Cron

The blocklist job also purges old data and updates the [daily totals](metrics.md), so it is needed even if
nothing uses the blocklist. Put these in the
crontab of the user that runs the server. They are the same with PM2 or systemd, and need neither:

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
pm2 reload spamshield3                 # or: sudo systemctl restart spamshield3
```

Keep that order. The new code may need the new tables, and migrations only add to the database, so the
old code keeps working until the restart. For several systemd processes, use the loop in
[Several processes](#several-processes).

## Undoing a release

Go back to the old code first. Every release is tagged from `v3.13.0`:

```bash
git checkout v3.13.0                   # the version you had before
npm ci
npm run build
pm2 reload spamshield3                 # or: sudo systemctl restart spamshield3
```

The old code works with the newer tables, so stop there unless the changelog says to undo the migrations. Only the
newer version has the files to do that, so switch to it and back. The server keeps running from `dist/`:

```bash
git checkout main                      # the version you are undoing
npm ci
./bin/ss3 db rollback
git checkout v3.13.0
npm ci
```

Run `git checkout main` before you next upgrade.

## Backups

```bash
./bin/ss3 db backup                                # a compressed dump in SS3_BACKUP_DIR
./bin/ss3 db list
./bin/ss3 db restore var/backups/<file>.sql.gz     # replaces every table, after asking
```

Backups hold personal data and aren't deleted for you. Only the user who ran the command can read a new one.
Files made by 3.12.1 or earlier may be open to other users: `chmod 600 var/backups/*.sql.gz`. Copy backups off
the machine, and remove old ones.
