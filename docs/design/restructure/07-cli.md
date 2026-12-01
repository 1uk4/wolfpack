# Step 7: The CLI

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F2, F3, F14. See [14-plan.md](14-plan.md).

The CLI is a thin client of the `/v1` API (step 6). One tool, one grammar.

## 1. Broken today

- **Several argument parsers:** a global one, raw argv slices in deploy, sandbox, pr, release, test, preview and stack, `node:util` in the sandbox command, and allow-list parsers in `release-args.ts`, `pr-prepare.ts` and `pr-post-merge.ts`. Unknown flags are silently passed through (only `kb` forwards them; the rest drop them). That once turned a dry-run reorg into a real one.
- **Stale flags:** `--rotate-key` is in the help but never parsed, so rotation never runs. `--runtime` is in the help but never read.
- **Mixed paths:** `kb` is an SSH passthrough. `work doctor` and `backfill` already use the Work API over HTTP (`fetch` with `WORK_ENDPOINT` and `WORK_TOKEN`). `domain` uses the hub registry. The wolf commands (`list`, `status`, `logs`, `restart`, and `host status`, `host sync`, `sync`) reach wolves through a per-host agent over HTTP with an `X-API-Key`, not through the hub and not over SSH (see the per-host agent in section 4). Direct SSH is in `deploy`, `kb`, `host add`, `host redeploy`, `sandbox` and `deployer.ts`; all of it is F3 work.
- **Mixed grammar:** verb-first and noun-first commands are mixed. The help lists `add domain` as a duplicate of `domain add`, but the switch rejects it, so it fails today. `config` means two things.
- **Output and exits:** `--json` works on only 4 commands. `process.exit` is called in `bin/wolfpack.ts` and in 19 command and support files. `NO_COLOR` is not supported (ANSI is hard-coded). Exit codes are only 0 and 1, with child codes passed through for `deploy`, `preview`, `stack` and `test`. The targets in section 2 are new in F3.
- **Library:** the exports of the CLI package index are dead.
- **SDK:** the HTTP client is console-shaped and routed through wolves. It has no pack, presence or usage methods, and no wolf status or logs. It has only `getWorkspaceStatus` (a thread's git state) for workspaces and `watchHubEvents` and `watchActivity` for events, with no type or workspace filter.
- **Other binaries:** `hubd` (serve, dev, export, import, pair, tokens, work-orphans, work-import, kb-backfill, kb-retire, rebuild) and `wolfpack-kb` (sweep, rebuild-vectors, status, doctor, reindex, reorg, rebuild, retire, unpark, flatten, history) have their own verbs that this design did not list. Their fate is in section 4.

## 2. Principles

- **One parser:** in-house, about 150 lines. A declarative command table that rejects unknown flags and generates help and docs.
- **Grammar:** `wolfpack <system> <verb>`, one-to-one with `/v1` routes.
- **SDK only:** no files and no SSH, except commands marked local.
- **Output:** human tables by default. `--json` works everywhere and prints the contract JSON unchanged. Errors read `error: <code>: <message>`. `NO_COLOR` is honoured (new in F3).
- **Global flags:** `--hub`, `--token`, `--workspace`, `--wolf`, `--profile`, `--json`, `--yes`, `--idempotency-key`. Only `--json` and `--yes` exist today. Today's `--profile` (worker or assistant, on `add wolf`) is renamed `--kind`, so the global `--profile` means a CLI profile. Today's `--host` (the target flag of `host`, `deploy` and `sync`) goes away: a machine is a positional name on `machine` verbs, and the hub comes from `--hub` or the profile.
- **Profiles:** kept in `~/.wolfpack/cli.yaml`. `local` is the loopback hub on port 7420. `remote` comes from `wolfpack login <hub>`. Today the file is `~/.wolfpack/config.yaml` (written by `setup`) and there is no profile code; this is new in F2 and F3. The workspace defaults to the focus of the thread named by `--wolf` (its home thread), then the profile default; a shell with no `--wolf` uses the profile default.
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

Code 9 is a 426 `version_mismatch` response to the `X-Protocol-Version` header (step 6). Code 5 covers the 412 `precondition_failed` on a stale `If-Match`. Code 8 has no matching error code in step 6 today: `machine_offline` is added in F1b, and whether a CLI verb that reaches a machine waits, queues or fails fast with 8 is open (F2, F12). Only 0 and 1 exist today.

- **Wolf tools:** the `task_*` tools become thin wrappers over the SDK. A wolf can do what the CLI can within the scope of its own per-wolf, per-machine token (step 6); wolf tokens do not gain owner-only actions such as approving a gate.

## 3. Command tree

- **Identity:** `login`, `profile`, `whoami`; `device ls|pair|revoke`.
- **pack:** `show`, `edit`, `apply`, `export`, `init`.
- **machine:** `ls`, `add`, `rm`, `cmd`, `key-ack`, `logs`.
- **wolf:** `ls`, `add`, `set`, `retire`, `restart`, `models`, `prompt`.
- **workspace:** `ls`, `show`, `new`, `set`, `push`, `rm`, `doctor`.
- **work:** `ls`, `show`, `new`, `set`, `mv`, `rm`, `record`, `start`, `release`, `graduate`, `requests`, `approve`, `reject`, `batch`.
  - `start` and `release` call `PUT` and `DELETE /v1/work/:id/hold`. Only the assignee can start. There is no `boundBy` or holder (step 2). Today's `claimItem` path is what F7 replaces; the hold route is the settled name and stays.
  - Today `work` has only `doctor` and `backfill-feature-stages`; the rest is new in F2 and F3.
- **thread:** `ls`, `open`, `show`, `send`, `focus`, `compact`, `close`, `reopen`, `rm`, `children`, `card`.
- **hub service:** `install`, `start`, `stop`, `status`, `logs`, `uninstall`. It must be cross-platform (launchd on a Mac, systemd on Linux) and must not depend on scripts from a checkout. Today `stack.mjs` is launchd-only, so the Linux side is new code in F3.
- **Others:**
  - `presence show`
  - `kb search|show|graph|commit|activity|rebuild`: ahead of the contract until F8 and F9a add the hub kb routes (today only `GET /v1/kb/activity` is known). Today `kb` is `status|reorg|rebuild|sweep|flatten` over SSH, and the `kb` CLI cannot be deleted until the hub kb route exists (F8).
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

Read since the first draft: `stack`, `dev-stack` and `preview` are thin wrappers over repo scripts; `stack.mjs` is launchd and `caffeinate` only. The wolf commands have no `ssh` call but go through the per-host agent, and `wolf-sync.ts` imports `provisionKbEngine` from `deployer.ts`, which uses SSH. `mesh` is named by the syncthing role and its test.

**`mesh` removal.** `mesh` is removed together with the syncthing role (`infra/roles/syncthing`), its test (`infra/tests/syncthing-role-folder-match.sh`), the CLI `mesh` test, and the infra docs that mention it (`infra/release/README.md` and `infra/owner-config.md` mention `sync --release`, `deploy` and `kb`; check each for `mesh` and syncthing). One change, in F3.

**Direct SSH left in the CLI** (F3 work, each to be replaced as the table says): `deploy.ts`, `kb.ts`, `host-add.ts`, `host-redeploy.ts`, `sandbox.ts` and `deployer.ts` (which `wolf-sync.ts` also reaches through `provisionKbEngine`).

**Per-host agent.** Today's per-host agent (`cli/src/agent-client.ts`, plain HTTP with `X-API-Key` for `list`, `status`, `logs` and `restart`) stays behind SDK methods until the machine channel carries logs, as described in `03-pack.md` (section 4, per-host agent). The CLI verbs `wolf ls`, `wolf restart`, `machine logs` call SDK methods, and the SDK picks the agent path or the machine command. It goes away when logs move to the channel (F12). The SDK gains `status` and `logs` (with follow) in F2.

**The `hubd` and `wolfpack-kb` binaries.** Their verbs fold into `wolfpack`: `hubd serve` and `dev` become `hub service`, `pair` and `tokens` become `device`, and `export`, `import` and the work and kb maintenance verbs (`work-orphans`, `work-import`, `kb-backfill`, `kb-retire`, `rebuild`) become hub maintenance commands. The `wolfpack-kb` verbs fold into `wolfpack kb` once the hub kb routes exist (F8, F9b); until then the binary stays. The exact verb names for the maintenance commands, and whether `work doctor` checks stay client-side, are open for F3.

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
- `kb` moves to the SDK. The SSH path is deleted, but only after the hub kb route exists (F8); until then the old command stays.
- `work doctor` becomes `workspace doctor` (already on the Work API over HTTP). Backfill is deleted.
- The help text loses `add domain` and `--runtime`. `--telegram-*` is live today (parsed and passed to `wolf add`), so its deletion is a decision, not a cleanup; it stays deleted per this step.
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
7. The work verbs are `start` and `release`, on `/hold` (confirmed in the fold-in against `02-work-item.md`).

## Verified against code

Date: 2026-12-01. Report: `verify/07.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- `work doctor` and `backfill` already use the Work API over HTTP (claim fixed). The per-host agent is named, kept behind SDK methods until the machine channel carries logs, and tied to the subsection in `03-pack.md`.
- `--profile` (worker or assistant) is renamed `--kind`; the global `--profile` is the CLI profile; `--host` goes away for a positional machine. Parser, `process.exit` (19 files), `NO_COLOR` and exit-code claims are marked as today versus new in F3.
- `mesh` removal is tied to the syncthing role, its test and the infra docs. The direct SSH sites are listed as F3 work. The `kb` CLI waits for the hub kb route (F8).
- The `hubd` and `wolfpack-kb` binaries have a stated fate (fold into `wolfpack`). `X-Protocol-Version` and `version_mismatch` wording is kept in the exit codes.
- Builds-in lines updated to split features.

Open for the build:
- Exact names of the hub maintenance verbs, and where `work doctor` checks live (F3).
- Who runs the `machine add` bootstrap on the new machine, and how `wolf add` provisions a remote wolf without SSH or the agent (F3, F5, F12).
- Whether machine-reaching verbs wait, queue or fail fast with code 8, and the `machine_offline` error code (F1b, F12).
- Where the `run` trust hash lives, and the card that prompts a wolf-side run (F3).
- Token order: `WOLFPACK_TOKEN` is above the systemd credential in section 6 while the cloud-wolf text prefers the credential (F3).
- The `kb` and `memory` verbs need hub routes that 08 and 09 own (F8, F9a).
- Rewriting or deleting the 17 CLI test files that pin today's verbs (F3).
