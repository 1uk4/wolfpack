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

### `pack show`

Show the pack document and its revision

### `pack edit`

Change pack settings (pack.patch)

- `--set <k=v>...`: key=value, repeatable (models.fast.model=<id>)

### `pack apply`

Replace the pack with the document in a file (pack.put); the hub hands it to the machines

- `--file <value>`: Pack document, YAML or JSON

## wolf

### `wolf add <name> <machine>`

Create a wolf on a machine (wolves.create)

### `wolf ls`

List wolves (wolves.list)

### `wolf status <wolf> [machine]`

Wolf state (online, offline, busy)

### `wolf restart <wolf>`

Restart a wolf service (wolves.restart)

### `wolf retire <wolf>`

Retire a wolf (wolves.retire)

### `wolf models <wolf>`

Model per tier for a wolf (wolves.get)

### `wolf set <wolf>`

Change wolf settings (wolves.update)

- `--set <k=v>...`: key=value, repeatable (models.fast.model=<id>)

### `wolf prompt <wolf>`

List a wolf's prompts, or replace one from a file (wolves.listPrompts, putPrompts)

- `--put`: Replace the prompt
- `--file <value>`: Prompt text file (with --put)

## usage

### `usage [wolf-or-subcommand]`

Model calls, tokens and cost; `usage context|ingest|install-schedule|uninstall-schedule` for the sub-reports

- `--since <value>`: 7d | 30d | 24h | YYYY-MM-DD | all
- `--by <value>`: wolf | model | billing | source | use | day
- `--no-ingest`: Read the ledger without ingesting first

## machine

### `machine add <name>`

Interactive VPS setup + agent deploy

- `--ip <value>`
- `--port <n>`

### `machine ls`

List machines (machines.list)

### `machine rm <machine>`

Remove a machine (machines.delete)

### `machine key-ack <machine> <fingerprint>`

Acknowledge a machine's key (machines.ackKey)

### `machine logs <machine> <target>`

Tail a service or wolf log on a machine

- `-f, --follow`: Keep streaming
- `--lines <n>`: Tail size (default 200)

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

List workspaces (workspaces.list)

### `workspace show <name>`

Workspace metadata (workspaces.get)

### `workspace set <name>`

Change workspace settings (workspaces.update)

- `--set <k=v>...`: key=value, repeatable

### `workspace doctor <name>`

Read-only hygiene check, run by the hub (GET /v1/workspaces/:id/doctor)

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
