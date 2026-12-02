# CLI command reference

Generated from `packages/cli/src/cli/table.ts` by `pnpm --filter @wolfpack/cli cli:docs`. Do not edit by hand.

## Global flags

- `--json`: Machine-readable output
- `-y, --yes`: Non-interactive: accept defaults
- `-h, --help`: Show help

## setup

### `setup`

First-time setup (hub + librarian + pack models)

## add

### `add wolf <name>`

Create a new wolf (interactive wizard)

- `--host <value>`: Target host (default from config)
- `--role <value>`
- `--profile <value>`: worker (local) | assistant (24/7 VPS, +telegram)
- `--domains <value>`: Subscribe to these domains, comma separated
- `--ext <value>`: Attach these extensions, comma separated
- `--telegram-token <value>`: Telegram bot token (assistant profile)
- `--telegram-owner <n>`: Telegram owner user id

## sync

### `sync [wolf]`

Deploy a wolf to its host (bundle); --all syncs every wolf

- `--host <value>`: Target host (default from config)
- `--all`: Sync every wolf on every host
- `--release <value>`: wolfd release tarball (or $WOLFD_RELEASE)
- `--reset-kb-base`: Rewrite a local wolf's KB_BASE from config

## list

### `list`

Show all wolves grouped by host

## status

### `status <wolf>`

Wolf health and service state

- `--host <value>`: Target host (default from config)

## logs

### `logs <wolf>`

View wolf logs

- `--host <value>`: Target host (default from config)
- `-f, --follow`: Stream logs in real time
- `--lines <n>`: Number of log lines (default 100)

## restart

### `restart <wolf>`

Restart a wolf service

- `--host <value>`: Target host (default from config)

## models

### `models [wolf]`

Resolved model per use (tier, model, thinking, source)

- `--host <value>`: Target host (default from config)

## usage

### `usage [wolf-or-subcommand]`

Model calls, tokens and cost; `usage context|ingest|install-schedule|uninstall-schedule` for the sub-reports

- `--since <value>`: 7d | 30d | 24h | YYYY-MM-DD | all
- `--by <value>`: wolf | model | billing | source | use | day
- `--no-ingest`: Read the ledger without ingesting first

## work

### `work doctor`

Read-only work-item hygiene check

- `--domain <value>`

### `work backfill-feature-stages`

Move features whose tasks all shipped to shipped

- `--dry-run`
- `--domain <value>`

## host

### `host add <name>`

Interactive VPS setup + agent deploy

- `--ip <value>`
- `--port <n>`

### `host list`

Show registered hosts

### `host status [name]`

Host health + wolf overview

### `host sync [name]`

Check den backup folders (read-only)

### `host redeploy [name]`

Re-provision + redeploy (preserves the API key)

## domain

### `domain list`

Declared domains + subscribers + entry counts

### `domain add <name>`

Declare a new domain

- `--label <value>`
- `--description <value>`

### `domain show <name>`

Domain metadata + subscribers

### `domain rm <name>`

Remove a domain declaration (guarded)

### `domain subscribe <wolf> <name>`

Attach a domain to a wolf

### `domain unsubscribe <wolf> <name>`

Detach a domain from a wolf

### `domain wolves <name>`

Manage a domain's subscribers (picker)

## mesh

### `mesh`

Reconcile den-backup Syncthing folders (--check reports drift only)

- `--check`

## config

### `config [wolf]`

Configure a wolf (domains, extensions, models); no wolf = pack models

- `--host <value>`: Target host (default from config)
- `--set <k=v>...`: key=value, repeatable (models.fast.model=<id>)

## deploy

### `deploy [args...]`

Host downloads + verifies a release, switches, health-checks, rolls back

Legacy: parses its own argv (raw argv slice in deployCmd wrapper); the rest of the command line is passed to it unchanged.

## sandbox

### `sandbox [args...]`

Copy a host's work ledger, KB lanes and a wolf's den into a dev root

Legacy: parses its own argv (node:util parseArgs in sandbox.ts); the rest of the command line is passed to it unchanged.

## kb

### `kb [args...]`

Knowledge-base tool on the librarian host (SSH)

Legacy: parses its own argv (SSH passthrough to the remote kb tool; flags belong to it (F8 replaces it)); the rest of the command line is passed to it unchanged.

## release

### `release [args...]`

Tag + push changed components; `release publish` dispatches the main channel

Legacy: parses its own argv (allow-list parser in release-args.ts); the rest of the command line is passed to it unchanged.

## pr

### `pr [args...]`

`pr prepare` opens/updates the release PR; `pr post-merge` finishes after the owner merges

Legacy: parses its own argv (allow-list parsers parsePrArgs / parsePostMergeArgs); the rest of the command line is passed to it unchanged.

## preview

### `preview [args...]`

Run a branch on the Mac stack and return to stable (<ref>|status|off)

Legacy: parses its own argv (own argv handling in preview.ts); the rest of the command line is passed to it unchanged.

## stack

### `stack [args...]`

Live Mac stack under launchd, and the sandboxed dev stack (`stack dev`)

Legacy: parses its own argv (own argv handling in stack.ts); the rest of the command line is passed to it unchanged.

## test

### `test [args...]`

Run vitest with a result cache; agents queue for a slot (run|related)

Legacy: parses its own argv (allow-list parser in commands/test.ts); the rest of the command line is passed to it unchanged.
