# Getting Started

For operators. This takes you from a checkout to a first classification.

## Requirements

- Node.js 22 or later
- MariaDB or MySQL, with an empty database and a user that can create tables in it
- The `mysql` and `mysqldump` command-line clients, for `ss3 db shell`, `backup` and `restore`
- The MaxMind GeoLite2 City, Country and ASN databases, in `/var/lib/GeoIP`. They are free with a
  MaxMind account, and `geoipupdate` keeps them current. The server won't start without all three

## Install

```bash
npm ci
install -m 600 .env.sample .env
```

`.env` holds passwords, so the server and `ss3` refuse to start if anyone but its owner can open it.

Fill in the four settings that have no default ([configuration.md](configuration.md) has the rest):

| Setting | Value |
|---|---|
| `SS3_DB_NAME`, `SS3_DB_USER`, `SS3_DB_PASSWORD` | The database |
| `SS3_CLASSIFICATION_HASH_SALT` | The output of `openssl rand -hex 32`. Don't change it later |

Then create the tables:

```bash
./bin/ss3 db migrate
```

## Add some rules

**A new database has almost no spam rules.** It holds the country list, with no country scored, and the
rules for registrations. The server runs, and IP reputation works, but a message that matches no rule scores
as ham, so most spam gets through until you add some: see [rules.md](rules.md).

If you have a Spam Shield 2 database, you can copy its rules. Set `SS2_DB_*` in `.env`, then:

```bash
./bin/ss3 db import-ss2-rules
```

It replaces the rules and country scores, and copies no messages, accounts, keys or address history.

To move a whole Spam Shield 2 database across instead, see
[parity.md](parity.md#adopting-a-spam-shield-2-database).

## Create an account and a key

```bash
./bin/ss3 accounts create --email owner@example.com --name "Example Ltd" --quota 10000
./bin/ss3 api-key create --licence 1 --notes "First key"
```

Use the account id the first command prints. The key is shown once, and only its hash is stored.

## Start it

```bash
npm run build
npm start
```

It listens on port 5041. For development, `npm run dev` restarts on every change. For production, see
[deployment.md](deployment.md).

## Classify something

```bash
curl http://127.0.0.1:5041/v3/classify/contact-message \
  -H 'Authorization: Bearer ss_your_key' \
  -H 'Content-Type: application/json' \
  -d '{"content": {"body": "Hello, do you have a table for two on Friday?"}}'
```

`classification.verdict` in the answer is `ham`, `neutral` or `spam`. The rest is in
[api-v3.md](api-v3.md).
