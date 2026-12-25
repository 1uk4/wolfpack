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

## doctor

### `doctor`

Check this machine can run a local pack (Node, pnpm, git, build, API key, home, ports, network); exit 1 when a required check fails

## pack

### `pack init`

Write the starter pack models into an empty pack (pack.put)

### `pack show`

Show the pack document and its revision

### `pack edit`

Change pack settings (pack.patch)

- `--set <k=v>...`: key=value, repeatable; values are JSON (null deletes; quote to force a string)

### `pack apply`

Replace the pack with the document in a file (pack.put); the hub hands it to the machines

- `--file <value>`: Pack document, YAML or JSON

## wolf

### `wolf add <name> [machine]`

Create a wolf (API-key transport) on a machine; default: this machine (wolves.create)

- `--machine <value>`: Machine to run on (default: this machine, from the paired workerd)
- `--domain <value>`: Domain (workspace) the wolf works in
- `--model <value>`: Main model id, e.g. claude-sonnet-5-5

### `wolf ls`

List wolves (wolves.list)

### `wolf status <wolf> [machine]`

Wolf state (online, offline, busy)

### `wolf restart <wolf>`

Restart a wolf service (wolves.restart; the hub relays it to the wolf)

### `wolf prompt <wolf>`

List a wolf's prompts, or replace one from a file with --put <id> --file (wolves.listPrompts, putPrompts; If-Match)

- `--put <value>`: Id of the prompt to replace
- `--file <value>`: Prompt text file (with --put)

### `wolf retire <wolf>`

Retire a wolf; its open items go to the owner unless --reassign-to (wolves.retire)

- `--reassign-to <value>`: Hand the open items to this wolf

### `wolf models <wolf>`

Model per tier for a wolf, from the pack entry (wolves.get)

### `wolf set <wolf>`

Change wolf settings as a merge patch; null deletes a key (wolves.update, If-Match)

- `--set <k=v>...`: key=value, repeatable; values are JSON (null deletes; quote to force a string)

## usage

### `usage [wolf-or-subcommand] [wolf]`

Model calls, tokens and cost; `usage context` (session context sizes, not ledger ingest) and `usage hub [wolf]` (hub summaries, usage.stats) are the sub-reports

- `--since <value>`: 7d | 30d | 24h | YYYY-MM-DD | all
- `--by <value>`: wolf | model | billing | source | use | day | thread
- `--thread <value>`: only rows of this thread id (<wolf>/<kind>-<item>)

## graph

### `graph`

The pack graph: nodes by kind with counts, and edges (GET /v1/graph). --workspace narrows it (--scope is an alias); --watch reprints on graph.changed

- `--scope <value>`: Alias of --workspace
- `--watch`: Keep running; refetch on graph.changed and resync (Ctrl-C stops)

## activity

### `activity`

Activity history, newest first (GET /v1/activity/history); --follow prints new rows as they are recorded

- `--verb <value>`: Only this verb (bound, shipped, ...)
- `--actor <value>`: Only this actor (a wolf name)
- `--target <value>`: A graph id (ent:x, work:x, mach:x) or kind:id
- `--since <value>`: ISO time or age: 1h, 2d
- `--until <value>`: ISO time or age: 1h, 2d
- `--limit <n>`: Rows to print, paged by cursor (default 50)
- `-f, --follow`: Keep running; print rows on activity.recorded (Ctrl-C stops)

## machine

### `machine add <name>`

Add a machine to the pack and print the one-line install with a machine:<name> pairing code (pack.patch with If-Match, identity.mintPairingCode; the hub serves GET /v1/install)

- `--roles <value>`: Comma list (default worker)
- `--channel <value>`: stable (default) or main
- `--hub-url <value>`: https (or private-network http) hub URL the new machine uses; required when this CLI's hub is loopback or a socket (default WOLFPACK_PUBLIC_HUB_URL, else this CLI's hub)

### `machine ls`

List machines (machines.list)

### `machine key-ack <machine> <fingerprint>`

Acknowledge a machine's key (machines.ackKey)

### `machine logs <machine> <target>`

Tail a service or wolf log on a machine (machine command logs.fetch)

- `-f, --follow`: Keep streaming
- `--lines <n>`: Tail size (default 200)

### `machine status <machine>`

Machine health + wolf overview

### `machine rotate <machine>`

Rotate a machine's keys (machines.command rotate); confirm with machine key-ack

### `machine ro-setup <ssh-target>`

Create the read-only wolfpack-ro ssh account on a host over admin ssh, with its own key and an ssh alias <name>-ro. One ro key per host: re-running from another machine replaces it. For a non-default port use your ssh config

- `--name <value>`: Alias for the host (required); the ssh alias is <name>-ro
- `--dry-run`: Print the script and config changes without connecting
- `--key <value>`: Admin ssh key file

## join

### `join <hub>`

Join this machine to an existing hub as a worker: pair with the code, install a user service (systemd --user or launchd) with a key file, start it

- `--code <value>`: Pairing code from `machine add` (not needed when already paired with this hub)
- `--wolves-dir <value>`: Wolves directory (default ~/wolves/local)
- `--port <n>`: Local workerd port (default 7142)
- `--workerd <value>`: Path to workerd.mjs (default: beside this CLI in the install bundle)
- `--no-start`: Write the service file but do not start it

## presence

### `presence`

Who is up: machines (link, last seen), wolves (state, focus) and consoles (presence.get)

## update

### `update apply <machine>`

Tell a machine to download, verify and switch to a release (machines.command update.apply)

- `--version <value>`: Not supported yet (pinned versions); update apply installs the channel latest

### `update rollback <machine>`

Roll a machine back to its previous release (machines.command update.rollback)

### `update status`

Channel and component versions (updates.get)

## login

### `login <hub>`

Pair this CLI with a hub and save a profile (default name: remote); the token goes to the keychain or a 0600 file

- `--code <value>`: Pairing code (prompted if absent)
- `--name <value>`: Profile name (default remote)
- `--label <value>`: Device label (default the host name)

## run

### `run [name] [args]...`

Run a workspace command from .wolfpack/commands.yaml (put the command's own flags after --); approved once per device

- `--list`: List the entries; needs no approval

## up

### `up`

Run a local pack of one in the foreground: scaffold a wolf, start wolfd and the console, print the URL (needs an Anthropic API key)

- `--wolf <value>`: Wolf name (default scout)
- `--wolfd-port <n>`: wolfd port (default 3141)
- `--console-port <n>`: Console port (default 3300)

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

### `workspace add <name>`

Create a workspace (workspaces.create)

- `--label <value>`: display label

### `workspace rm <name>`

Delete a workspace; its KB folder stays (workspaces.delete)

### `workspace show <name>`

Workspace metadata (workspaces.get)

### `workspace set <name>`

Change workspace settings (workspaces.update)

- `--set <k=v>...`: key=value, repeatable

### `workspace push [name]`

Push workspace.yaml to the hub; a stale base is refused (workspaces.putShape)

- `--file <value>`: path to workspace.yaml (default: the one at or above the current directory)

### `workspace instructions <action> <name>`

Sync hub instructions and standards: pull|push|seed <name> (workspaces.instructions*)

- `--dir <value>`: local directory (default .wolfpack/instructions/<name>)
- `--from <value>`: seed: repo root holding AGENTS.md and packages/agents/standards
- `--delete <value>`: push: delete this doc (uses the recorded revision)
- `--force`: pull: overwrite local edits

### `workspace prune`

List finished sub-agent worktrees that are clean and merged; --apply removes them and their branches (asks first, never forces)

- `--apply`: Remove them
- `--yes`: Do not ask before removing
- `--root <value>`: workspaces root (default <wolf home>/workspaces)

### `workspace tidy`

Move worktrees next to the workspace folder of their repo; dry run unless --apply

- `--apply`: Do the moves (asks first)
- `--root <value>`: workspaces root (default <wolf home>/workspaces)
- `--assume-idle`: Treat no thread as running (wolfd state is not read)

### `workspace doctor <name>`

Check workspace.yaml against the hub: invalid, stale or differing (workspaces.get)

- `--file <value>`: path to workspace.yaml (default: the one at or above the current directory)

## hub

### `hub serve`

Run the hub in this process (--snapshot <host> serves a read-only copy of a host)

- `--data-dir <value>`: Hub data dir (default $WOLFPACK_HUB_DATA_DIR or ~/.wolfpack/hub)
- `--port <n>`: Default 3142
- `--host <value>`
- `--socket <value>`
- `--socket-mode <value>`
- `--console-url <value>`
- `--seed-domains <value>`
- `--seed-wolf <k=v>...`
- `--snapshot <value>`: Pull a read-only copy of <host> and serve it (dev mode)
- `--allow-network`

### `hub service <action>`

Hub as a per-user service: install|start|stop|status|logs|uninstall (launchd on macOS, systemd on Linux)

- `--data-dir <value>`
- `--port <n>`
- `-f, --follow`
- `-n, --lines <n>`

### `hub export`

Local, hub stopped: write the hub state to a tar

- `--data-dir <value>`
- `--out <value>`

### `hub import`

Local: restore a tar into a missing or empty data dir (needs --yes)

- `--data-dir <value>`
- `--in <value>`

### `hub work-orphans`

Local, hub stopped: list (default) or delete (--apply --yes) lone work.created items with no file

- `--data-dir <value>`
- `--apply`
- `--force`

### `hub kb-retire`

Retire KB entries through the running hub (owner only)

- `--id <k=v>...`: Entry id, repeatable
- `--dry-run`
- `--force`

### `hub rebuild <sub> [a] [b]`

KB section rebuild through the running hub: preview <domain> | apply <planId> | restore <domain> <stamp> | ls

- `--wait`
- `--from-scratch`
- `--allow-collapse`
- `--allow-kmeans-fallback`
- `--apply-cross-moves`
- `--approve-move <k=v>...`

## device

### `device pair`

Local: print a single-use pairing code (valid 10 minutes) for a device

- `--data-dir <value>`
- `--kind <value>`: worker | console | browser (default browser)
- `--host-id <value>`
- `--url <value>`
- `--label <value>`
- `--signed`
- `--owner`

### `device ls`

List paired devices (never the secrets)

### `device revoke <id>`

Revoke a device (needs --yes)

### `device owner [id]`

Local, host only: mark a device (or the token in --token-file) as the hub owner

- `--data-dir <value>`
- `--unset`
- `--token-file <value>`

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

## test

### `test [args...]`

Moved: use "wolfpack run test"

Legacy: parses its own argv (hint only; the tool is in packages/devtools); the rest of the command line is passed to it unchanged.

## pr

### `pr [args...]`

Moved: use "wolfpack run pr"

Legacy: parses its own argv (hint only; the tool is in packages/devtools); the rest of the command line is passed to it unchanged.

## release

### `release [args...]`

Moved: use "wolfpack run release"

Legacy: parses its own argv (hint only; the tool is in packages/devtools); the rest of the command line is passed to it unchanged.

## preview

### `preview [args...]`

Moved: use "wolfpack run preview"

Legacy: parses its own argv (hint only; the tool is in packages/devtools); the rest of the command line is passed to it unchanged.

## stack

### `stack [args...]`

Moved: use "wolfpack run stack"

Legacy: parses its own argv (hint only; the tool is in packages/devtools); the rest of the command line is passed to it unchanged.

## sandbox

### `sandbox [args...]`

Moved: use "wolfpack run sandbox"

Legacy: parses its own argv (hint only; the tool is in packages/devtools); the rest of the command line is passed to it unchanged.

## runtime

### `runtime migrate`

Move this Mac's stack from the source checkout onto the one bundle update path (plist backups kept; --revert undoes it)

- `--dry-run`: Print the plan and change nothing
- `--revert`: Restore the .bak plists and set runtime: source
