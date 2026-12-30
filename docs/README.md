# Documentation

## Running an instance

- [getting-started.md](getting-started.md): requirements, installation and a first request
- [configuration.md](configuration.md): every setting
- [deployment.md](deployment.md): PM2 or systemd, cron, health checks, upgrades, backups and undoing a release
- [cli.md](cli.md): every `ss3` command, and the exit codes
- [accounts-sites-and-keys.md](accounts-sites-and-keys.md): who is calling, for which website, and
  what they may do
- [rules.md](rules.md): correcting a wrong verdict, and changing the rules
- [blocklist.md](blocklist.md): the exported IP blocklist for firewalls
- [imported-networks.md](imported-networks.md): the Spamhaus DROP ranges
- [datacenter-asns.md](datacenter-asns.md): recognising datacenter addresses
- [metrics.md](metrics.md): daily activity totals, and where they come from
- [privacy.md](privacy.md): what personal data is stored, and for how long

## Calling the API

- [api-v3.md](api-v3.md): the `/v3` API. Use this for anything new
- [api-legacy.md](api-legacy.md): the older routes, for clients that haven't moved yet

## Developing

- [development.md](development.md): the code's layout, checks, tests and dependencies
- [parity.md](parity.md): the scoring behaviour that must not change
- [rule-lookups.md](rule-lookups.md): how rules are held in memory and reloaded
- [CHANGELOG.md](../CHANGELOG.md): what changed in each release
- [SECURITY.md](../SECURITY.md): how to report a vulnerability
