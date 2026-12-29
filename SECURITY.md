# Security policy

## Reporting a vulnerability

**Please don't report a vulnerability in a public GitHub issue.**

Use GitHub's private form: [Report a vulnerability](https://github.com/headwalluk/spamshield3/security/advisories/new).
If you can't use GitHub, email `webmaster@headwall-hosting.com`.

Please include:

- the version you tested
- a small script or set of steps that reproduces the problem, and what happened when you ran it
- what an attacker could do with it, and what they'd need first
- anything you haven't confirmed

Reports prepared with AI tools are welcome if you've run the reproduction yourself.

## What counts

Spam Shield 3 takes text from strangers, holds personal data and API keys for several accounts, and decides
which IP addresses get blocked, so these are the reports we're most interested in:

- calling a route without the key or permission it needs, or reading or changing another account's data
- getting hold of an API key, or of the personal data in stored messages
- running SQL or commands through a request, or through a list the server downloads
- a request that crashes a worker, or holds it up long enough to stop it answering
- text that switches the scoring off, so that anything sent with it gets through
- making the server trust, or block, an address it shouldn't, without a valid key

Two things aren't vulnerabilities. Spam that scores too low, or a real message that scores too high, is
ordinary work on the rules. And any valid key can report an address, which lowers its reputation for every
account on that server: that's how it's meant to work. Please open an
[ordinary issue](https://github.com/headwalluk/spamshield3/issues) for those.

## What happens next

We'll try to reproduce the problem and tell you what we find. If it's confirmed, we'll release a
fix, then publish a GitHub security advisory. Please keep the details private until then. We'll
credit you in the advisory and the changelog unless you'd rather we didn't.

We decide case by case whether to request a CVE. There's no bug bounty.

## Supported versions

Fixes go into a new release of the latest version. Older versions aren't patched, so please check
that the problem is still there in the latest release.
