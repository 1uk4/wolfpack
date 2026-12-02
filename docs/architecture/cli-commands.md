# CLI command reference

Generated from `packages/cli/src/cli/table.ts` by `pnpm --filter @wolfpack/cli cli:docs`. Do not edit by hand.

## Global flags

- `--hub <value>`: Hub URL (default from the profile)
- `--token <value>`: Auth token (default from the token lookup)
- `--workspace <value>`: Workspace to act in (default from the wolf's focus or the profile)
- `--wolf <value>`: Act as this wolf
- `--profile <value>`: CLI profile (local, remote)
- `--idempotency-key <value>`: Make a write safe to retry
- `--json`: Machine-readable output
- `-y, --yes`: Non-interactive: accept defaults
- `-h, --help`: Show help

## pack

### `pack init`

First-time setup (hub + librarian + pack models)

### `pack apply [wolf] [machine]`

Deploy a wolf to its machine (bundle); --all applies every wolf

- `--all`: Apply every wolf on every machine
- `--release <value>`: wolfd release tarball (or $WOLFD_RELEASE)
- `--reset-kb-base`: Rewrite a local wolf's KB_BASE from config

### `pack edit`

Edit the pack's models

- `--set <k=v>...`: key=value, repeatable (models.fast.model=<id>)

## wolf

### `wolf add <name> [machine]`

Create a new wolf (interactive wizard)

- `--role <value>`
- `--kind <value>`: worker (local) | assistant (24/7 VPS)
- `--domains <value>`: Subscribe to these domains, comma separated
- `--ext <value>`: Attach these extensions, comma separated

### `wolf ls`

Show all wolves grouped by machine

### `wolf status <wolf> [machine]`

Wolf health and service state

### `wolf logs <wolf> [machine]`

View wolf logs

- `-f, --follow`: Stream logs in real time
- `--lines <n>`: Number of log lines (default 100)

### `wolf restart <wolf> [machine]`

Restart a wolf service

### `wolf models [wolf] [machine]`

Resolved model per use (tier, model, thinking, source)

### `wolf set <wolf> [machine]`

Configure a wolf (domains, extensions, models)

- `--set <k=v>...`: key=value, repeatable (models.fast.model=<id>)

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

## machine

### `machine add <name>`

Interactive VPS setup + agent deploy

- `--ip <value>`
- `--port <n>`

### `machine ls`

Show registered machines

### `machine status [name]`

Machine health + wolf overview

### `machine redeploy [name]`

Re-provision + redeploy (preserves the API key)

## login

### `login <hub>`

Pair this CLI with a hub and save a profile (default name: remote); the token goes to the keychain or a 0600 file

- `--code <value>`: Pairing code (prompted if absent)
- `--name <value>`: Profile name (default remote)
- `--label <value>`: Device label (default the host name)

## whoami

### `whoami`

Show the resolved profile, hub and token source (never the token)

## profile

### `profile ls`

List profiles (* marks the default)

### `profile use <name>`

Set the default profile

### `profile rm <name>`

Remove a profile and its stored token

## workspace

### `workspace ls`

Declared workspaces + entry counts

### `workspace new <name>`

Declare a new workspace

- `--label <value>`
- `--description <value>`

### `workspace show <name>`

Workspace metadata

### `workspace rm <name>`

Remove a workspace declaration (guarded)

## kb

### `kb search <query>`

Search the knowledge base

### `kb show <id>`

Show one KB entry

### `kb graph`

KB graph

### `kb commit`

Commit pending KB changes

### `kb activity`

Recent KB activity

### `kb [args...]`

Legacy SSH kb tool: status|reorg|rebuild|sweep|flatten (the hub `kb rebuild` replaces it in F8)

Legacy: parses its own argv (SSH passthrough to the remote kb tool; flags belong to it (F8 replaces it)); the rest of the command line is passed to it unchanged.

## memory

### `memory status`

Memory pipeline status

### `memory tree`

Memory tree

### `memory topic <name>`

Show a memory topic

### `memory observations`

List observations

### `memory consolidate`

Run consolidation

### `memory promote`

Promote topics to the KB

### `memory contribute <text>`

Contribute a note to memory

## deploy

### `deploy [args...]`

Host downloads + verifies a release, switches, health-checks, rolls back

Legacy: parses its own argv (raw argv slice in deployCmd wrapper); the rest of the command line is passed to it unchanged.

## sandbox

### `sandbox [args...]`

Copy a host's work ledger, KB lanes and a wolf's den into a dev root

Legacy: parses its own argv (node:util parseArgs in sandbox.ts); the rest of the command line is passed to it unchanged.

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
