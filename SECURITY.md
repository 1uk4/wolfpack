# Security policy

## Supported versions

Only the latest release of the Mac app on the **stable** channel gets security fixes. The **main** channel is a daily build and is not supported.

| Version | Supported |
|---|---|
| Latest stable release | Yes |
| Older releases | No. Update first. |

TODO (owner): confirm this policy once there is more than one stable release line.

## Report a vulnerability

Use GitHub private vulnerability reporting:

1. Go to the [Security tab](https://github.com/1uk4/wolfpack/security) of the repo.
2. Choose **Report a vulnerability**.
3. Describe what you found, how to reproduce it and what it could do.

Please do not open a public issue, pull request or discussion for a vulnerability.

Do not include real API keys or other people's data in your report.

## What to expect

These are targets, not promises. Wolfpack is a small project.

- We acknowledge your report within 7 days.
- We tell you whether we think it is a real issue within 14 days.
- We aim to ship a fix for confirmed issues within 90 days, sooner for serious ones.
- We credit you in the release notes if you want, and keep your report private until a fix is out.

## Scope

In scope: the code in this repo, including the Mac app, the console, the hub and the CLI.

Out of scope: problems in third-party services or dependencies (report those upstream), and attacks that need an already-compromised machine.

What Wolfpack stores, sends and logs: [docs/privacy.md](docs/privacy.md).
