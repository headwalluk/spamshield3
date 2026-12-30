# SpamShield 3

SpamShield is an API that tells a website whether something it has just been sent is spam. It checks
contact forms, comments, forum posts and new registrations, and answers ham, neutral or spam with its
reasons.

It also keeps a reputation for IP addresses, built from the spam and abuse its clients report. That feeds
the scoring, and can be exported as a blocklist for firewalls.

You can run your own instance. It needs Node.js 22, MariaDB or MySQL, and the free MaxMind GeoLite2
databases.

## Documentation

**Running an instance**

- [Getting started](docs/getting-started.md): requirements, installation and a first request
- [Configuration](docs/configuration.md): every setting
- [Deployment](docs/deployment.md): PM2 or systemd, cron, health checks, upgrades and backups
- [The `ss3` command](docs/cli.md): every command, and the exit codes
- [Accounts, sites and API keys](docs/accounts-sites-and-keys.md): who may call it, and for which website
- [Changing the rules](docs/rules.md): correcting a wrong verdict
- [Daily activity totals](docs/metrics.md): the figures behind a chart of recent activity
- [Personal data and retention](docs/privacy.md): what is stored, and for how long
- [The IP blocklist](docs/blocklist.md), [imported networks](docs/imported-networks.md) and
  [datacenter ASNs](docs/datacenter-asns.md)

**Calling the API**

- [The `/v3` API](docs/api-v3.md): use this for anything new
- [The legacy API](docs/api-legacy.md): for clients that haven't moved yet

**Developing**

- [Development](docs/development.md): the code's layout, checks, tests and dependencies
- [Scoring parity](docs/parity.md): the behaviour that must not change
- [Rule lookups](docs/rule-lookups.md): how rules are held in memory and reloaded
- [Changelog](CHANGELOG.md)
- [Security policy](SECURITY.md): how to report a vulnerability

## Licence

[GNU AGPL v3.0 or later](LICENSE). Copyright (c) 2026 Paul Faulkner.
