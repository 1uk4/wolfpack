# Step 7: The CLI

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F2, F3, F14. See [14-plan.md](14-plan.md).

The CLI is a thin client of the `/v1` API (step 6). One tool, one grammar.

## 1. Broken today

- **Four argument parsers:** a global one, raw argv slices, and `node:util` in the sandbox command. Unknown flags are silently passed through. That once turned a dry-run reorg into a real one.
- **Stale flags:** `--rotate-key` is in the help but never parsed, so rotation never runs. `--runtime` is in the help but never read.
- **No hub API path:** `kb` is an SSH passthrough. Work doctor and backfill read ledger files. Domain and wolf commands use the hub registry and SSH.
- **Mixed grammar:** verb-first and noun-first commands are mixed. `add domain` duplicates `domain add`. `config` means two things.
- **Output and exits:** `--json` works on only 4 commands. Each command calls `process.exit` itself.
- **Library:** the exports of the CLI package index are dead.
- **SDK:** the HTTP client is console-shaped and routed through wolves. It has no pack, workspace, presence or events methods.

## 2. Principles

- **One parser:** in-house, about 150 lines. A declarative command table that rejects unknown flags and generates help and docs.
- **Grammar:** `wolfpack <system> <verb>`, one-to-one with `/v1` routes.
- **SDK only:** no files and no SSH, except commands marked local.
- **Output:** human tables by default. `--json` works everywhere and prints the contract JSON unchanged. Errors read `error: <code>: <message>`. `NO_COLOR` is honoured.
- **Global flags:** `--hub`, `--token`, `--workspace`, `--wolf`, `--profile`, `--json`, `--yes`, `--idempotency-key`.
- **Profiles:** kept in `~/.wolfpack/cli.yaml`. `local` is the loopback hub on port 7420. `remote` comes from `wolfpack login <hub>`. The workspace defaults to the thread's focus, then the profile default.
- **Pagination:** `--limit`, `--cursor`, `--all`. SSE tails resume.
- **Exit codes:**

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | other error |
| 2 | usage |
| 3 | not_found |
| 4 | auth |
| 5 | conflict |
| 6 | not_ready |
| 7 | gate_required |
| 8 | machine_offline |
| 9 | upgrade_required |

- **Wolf tools:** the `task_*` tools become thin wrappers over the SDK. A wolf can do anything the CLI can, under its own token.

## 3. Command tree

- **Identity:** `login`, `profile`, `whoami`; `device ls|pair|revoke`.
- **pack:** `show`, `edit`, `apply`, `export`, `init`.
- **machine:** `ls`, `add`, `rm`, `cmd`, `key-ack`, `logs`.
- **wolf:** `ls`, `add`, `set`, `retire`, `restart`, `models`, `prompt`.
- **workspace:** `ls`, `show`, `new`, `set`, `push`, `rm`, `doctor`.
- **work:** `ls`, `show`, `new`, `set`, `mv`, `rm`, `record`, `start`, `release`, `graduate`, `requests`, `approve`, `reject`, `batch`.
  - `start` and `release` call `PUT` and `DELETE /v1/work/:id/hold`. Only the assignee can start.
- **thread:** `ls`, `open`, `show`, `send`, `focus`, `compact`, `close`, `reopen`, `rm`, `children`, `card`.
- **hub service:** `install`, `start`, `stop`, `status`, `logs`, `uninstall`. It must be cross-platform (launchd on a Mac, systemd on Linux) and must not depend on scripts from a checkout.
- **Others:**
  - `presence show`
  - `kb search|show|graph|commit|activity|rebuild`
  - `memory status|tree|topic|observations|consolidate|promote|contribute`
  - `usage show|by|context`
  - `events tail`
  - `settings get|set`
  - `update status|apply|rollback`
  - `plugin ls|add|enable|rm`
  - `run <name>` (section 5)

## 4. Local commands: verdicts

Every local command was classified. The owner accepted the table as written.

| Verdict | Commands | What happens |
|---|---|---|
| Product | `stack install` and friends; `setup` | `stack install` becomes `hub service install\|start\|stop\|status\|logs\|uninstall`. `setup` becomes `pack init`, on the SDK. |
| Workspace command | `test`, `pr`, `release`, `preview`, `stack dev`, `sandbox` | Move to the wolfpack repo's own workspace commands (section 5). `pr` re-points its work lookup to the SDK. `release` is one shared planner with auto-tag. `sandbox` is trimmed: the ledger copy is dropped. |
| Machine command or job | `deploy`; `usage ingest`; `host add` | `deploy` becomes `update apply` and `rollback` (the host script stays). `usage ingest` becomes a machine job posting to `POST /v1/usage`. `host add` becomes `machine add`: a pairing code plus a one-line bootstrap, no SSH. |
| Delete | `usage install-schedule`; `host redeploy`; `host list`, `host status`; `host sync`; `kb` over SSH; `mesh` | `host redeploy` is replaced by the rotate machine command. The `mesh` and file-sync commands are deleted now. A `backup` machine command comes later, with the den migration tool. Until then there is no den backup command. |

Not read yet: the bodies of the stack, dev-stack and preview scripts, the wolf commands, and whether `mesh` was actually used. Check these at build time, along with the tail of the main CLI file and SSH use inside the host and wolf commands.

## 5. Workspace commands

Tooling for building a repo belongs to that repo's workspace, not to the product CLI.

- **File:** `<workspace root>/.wolfpack/commands.yaml`. Each entry is `{name, run: argv[], cwd, description, args, env names, needs}`.
- **Run:** `wolfpack run <name>`. `wolfpack run --list` shows the entries.
- **Trust:** the first run prompts and stores the file hash. A change prompts again. Wolves can run only entries the owner has approved.
- **Plugins** can ship entries too.
- **No fallthrough:** typing `wolfpack test` prints a one-line hint to use `wolfpack run test`.
- **Effect:** the product binary stops importing repo scripts.

## 6. Tokens

Lookup order, first hit wins:
1. `--token`.
2. `WOLFPACK_TOKEN`.
3. A systemd credential (`$CREDENTIALS_DIRECTORY`) or `WOLFPACK_TOKEN_FILE`.
4. The OS keychain: `security` on macOS, or `secret-tool` on Linux only when a desktop session bus is present.
5. A 0600 file at `$XDG_STATE_HOME/wolfpack/tokens.json`. It is refused if its permissions are looser.

It must work on Linux, because the target is cloud wolves on Linux servers.
- Headless servers have no keychain, so they use steps 2, 3 or 5.
- Desktops use the keychain: Keychain on macOS, libsecret on Linux.
- A cloud wolf has a per-wolf, per-machine token, held as `LoadCredential=` or a 0600 environment file. It never goes in `wolf.yaml` or on the command line. The rotate machine command handles rotation.
- No native module: the CLI shells out to the keychain tools.

## 7. Plugins

- A plugin's manifest declares `commands: [{group, verb, args, flags, route}]`. They load when the plugin is enabled in `pack.yaml`.
- A plugin's commands may call only `/v1/plugins/<id>/*`.
- They follow the same rules as built-ins: no clashes with built-in groups, and the same parser, flags and exit codes.

## 8. Migration

- `add wolf` becomes `wolf add`. List, status, logs and restart move under `wolf` and `machine`. `sync` becomes `pack apply`. `models` and `config` become `wolf models`, `wolf set` and `pack edit`.
- `domain` becomes `workspace`. Subscribe and unsubscribe are deleted, because roles replace them.
- `host` becomes `machine`.
- `kb` moves to the SDK. The SSH path is deleted.
- `work doctor` becomes `workspace doctor`. Backfill is deleted.
- Stale flags deleted: `--rotate-key` (replaced by the rotate machine command plus key-ack), `--runtime`, `--telegram-*`.
- The package index is rebuilt as the SDK plus per-system libraries.
- Cutover: no alias window.

## 9. Decisions

Settled by the owner on 2026-11-30:
1. The parser is in-house, about 150 lines.
2. One tool. Build tooling moves to workspace commands, reached only through `wolfpack run <name>`.
3. The verdict table in section 4 is accepted as written.
4. Tokens use the keychain plus a `WOLFPACK_TOKEN` override, with the Linux fallbacks in section 6.
5. `task_*` tools become thin SDK wrappers.
6. Mesh and file-sync commands are deleted now. A `backup` machine command comes later.
7. The work verbs are `start` and `release`.
