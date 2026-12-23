# CLI architecture

Status: as built at the end of F3 (feature `work-wolfpack-ttXm1c6`). The design is 07-cli.md (frozen); where the code differs, the decision records below win. The full command list is generated, not copied here: [cli-commands.md](cli-commands.md) (`pnpm --filter @wolfpack/cli cli:docs`).

The CLI is a thin client of the `/v1` API through the SDK ([sdk.md](sdk.md)). Source: `packages/cli/src`. The package index (`src/index.ts`) exports nothing; the package exposes only the `wolfpack` bin and four subpaths (`config`, `paths`, `extensions`, `bundle`) that `packages/devtools` imports.

## Command tree

By group (verbs in cli-commands.md):

- `pack` (init, show, edit, apply), `wolf` (add, ls, status, restart, retire, models, set, prompt), `machine` (add, ls, rm, key-ack, logs, status, rotate), `workspace` (ls, show, set, doctor), `usage`, `graph` (`getGraph`; `--scope` is an alias of `--workspace`, the route has only `workspace`), `activity` (`getActivityHistory`, paged by cursor up to `--limit`; `--since`/`--until` take ISO or ages like `1h`, `2d`): SDK calls. `graph --watch` and `activity --follow` read `watchHubEvents` and refetch on `graph.changed` / `activity.recorded` (the primary triggers), with `work.changed`, `kb.changed` and `resync` as fallbacks for a hub that does not send them yet.
- `update` (apply, rollback, status): machine updates through the machine channel, no SSH.
- `login`, `whoami`, `profile` (ls, use, rm): profiles and tokens.
- `hub` (serve, service, export, import, work-orphans, kb-retire, rebuild) and `device` (pair, ls, revoke, owner): the folded `hubd` binary (decision 0003).
- `kb`, `memory`: see "Route verbs not ready".
- `run`: workspace commands (devtools).
- `test`, `pr`, `release`, `preview`, `stack`, `sandbox`: hint only, exit 2 ("use `wolfpack run <name>`").

## Dispatch

`cli/table.ts` (the declarative command table: group, verb, args, flags, `run`) → `cli/parse.ts` (matches `group verb`, reads flags against the command's declaration plus the global flags; an undeclared flag is a `UsageError`, never dropped) → `cli/main.ts` (`main(argv, io)` returns the exit code; prints errors) → `bin/wolfpack.ts` (the only `process.exit`). Help (`cli/help.ts`) and `cli-commands.md` come from the same table. Handlers are loaded lazily with `import()`. A few legacy commands are `passthrough` (they parse their own argv): only the SSH `kb` tool (status, reorg, rebuild, sweep, flatten) and the hint-only build verbs.

## Globals and Ctx

Global flags: `--hub`, `--token`, `--workspace`, `--wolf`, `--profile`, `--idempotency-key`, `--json`, `-y/--yes`, `-h/--help`. `buildCtx` turns them into `Ctx` (`hub, token, workspace, wolf, profile, json, yes, idempotencyKey`), passed to every handler. Worker/assistant kind is `--kind`; `--profile` is always the CLI profile.

## Profiles and tokens

- `~/.wolfpack/cli.yaml`: `{default?, profiles: {<name>: {hub, workspace?}}}`, no secrets (`cli/profiles.ts`). `local` is implicit: `http://127.0.0.1:3142` (decision 0005). The old `~/.wolfpack/config.yaml` is not read.
- Token lookup, first hit wins (decision 0004, `cli/tokens.ts`): `--token`; systemd credential `$CREDENTIALS_DIRECTORY/wolfpack-token` or the file in `WOLFPACK_TOKEN_FILE`; `WOLFPACK_TOKEN`; OS keychain (`security` on macOS, `secret-tool` on Linux with a session bus); `$XDG_STATE_HOME/wolfpack/tokens.json` (refused unless mode 0600). The key is the profile name, or the hub URL with `--hub`. A token never goes on a command line.

## Exit codes and --json

Exit codes come from `cliExitCode` in `@wolfpack/protocol` (`CLI_EXIT`), one table: 0 ok, 1 other, 2 usage, 3 not_found, 4 auth (unauthenticated, forbidden), 5 conflict (conflict, precondition_failed, assignee_busy), 6 not_ready, 7 gate_required, 8 machine_offline, 9 upgrade_required (version_mismatch). Ctrl-C in a prompt exits 130. Errors (`CliError`, `UsageError`, `V1ClientError`) are mapped in `cli/errors.ts` `toExit`; unknown errors are `internal`, exit 1.

Handlers return `{data, human}` through `cli/output.ts` `emit`: with `--json` stdout is exactly `data` (the SDK value); otherwise the human text. Errors go to stderr: `error: <code>: <message>`, or with `--json` `{"error":{"code","message"}}`. `NO_COLOR` is honoured (`cli/style.ts`).

## SDK use

`cli/resolve.ts` `resolveClient(ctx)` resolves profile, hub and token once and returns a `createV1Client` client (plus `createMachineOps` for machine logs and status in `commands/sdk-groups.ts`). Hub and wolf reach is by SDK or plain hub HTTP only.

### Route verbs not ready

- `kb search|show|graph|commit|activity` throw `not_ready` (exit 6) until F8 (hub kb routes); `memory *` until F9. No SDK call is made.
- `workspace doctor` and the `hub` maintenance verbs call hub routes (`GET /v1/workspaces/:id/doctor`, `POST /v1/hub/maintenance/<op>`, decision 0003); a hub answering 404/405 (501 for doctor) gives `not_ready`.
- SDK methods whose route no server has yet throw the SDK's `unavailable` (exit 1) naming the owner feature (F5 machines/wolves create, F6 workspaces, F7 work, F9, F10, F12): see decisions/0001.

## No SSH

No CLI source spawns or names `ssh`, `scp` or `rsync`; machines are changed through the machine channel (`update apply`, `machine add`, `pack apply`). A scan test (`commands/machine-update.test.ts`) enforces it, with one exemption: `commands/kb.ts` and `ssh-helper.ts`, the legacy `kb status|reorg|rebuild|sweep|flatten` passthrough, deleted in F8.

## Hub service and hub/device verbs

`hub service install|start|stop|status|logs|uninstall` (`hub-service.ts`) manages a launchd agent on macOS and a systemd user unit on Linux; both run `<node> <wolfpack bin> hub serve ...`. `hub serve|export|import|work-orphans|work-import|kb-backfill|kb-retire|rebuild` and `device pair|owner` are local verbs: they call `@wolfpack/hubd`'s `main` in-process, imported lazily so ordinary commands never load hubd and its native modules (hubd has no bin of its own; `@wolfpack/cli` declares `ci.affectedBy` hubd). `device ls|revoke` and the maintenance verbs go through the hub with the caller's token.

## wolfpack run, trust and devtools

`wolfpack run <name> [-- args]` / `run --list` runs an entry of `<root>/.wolfpack/commands.yaml` as an argv (no shell). Trust is per device: the sha256 of the file per absolute path in `$XDG_STATE_HOME/wolfpack/trust.json`; an owner approves on a terminal (or `-y`), a changed file asks again. A wolf (`WOLFPACK_AGENT_RUN=1`) never prompts: it exits 7 (`gate_required`) with an instruction on stderr; there is no hub approval card yet. The wolf gate is advisory: a process can clear its env, so real enforcement needs a hub approvals kind (follow-up, decision 0006). The commands file is looked up from the cwd to the repo root (never above HOME; outside a repo only the cwd) and must be owned by the current user. The entries run `packages/devtools` (private, unpublished: test, pr, release, preview, stack, sandbox), decision 0006.

## Decision records

- [0001](decisions/0001-sdk-transition-shim.md): the SDK shim and the callers left on legacy HTTP (superseded in F18: the shim is deleted).
- [0003](decisions/0003-hub-maintenance-routes.md): names of the folded `hubd` verbs, the hub maintenance routes and the workspace doctor route.
- [0004](decisions/0004-token-order.md): token lookup order (a deviation from 07 section 6).
- [0005](decisions/0005-local-hub-port.md): the implicit `local` profile is loopback port 3142, not 7420.
- [0006](decisions/0006-devtools-package.md): build tooling lives in the private devtools package; the run-trust gate has no hub card yet.

Numbering: 0002 is reserved by an open F4 PR.

## Design decisions

Settled by the owner during the restructure design; they hold unless a decision record above says otherwise.

### Cli

1. The parser is in-house, about 150 lines.
2. One tool. Build tooling moves to workspace commands, reached only through `wolfpack run <name>`.
3. The verdict table in section 4 is accepted as written.
4. Tokens use the keychain plus a `WOLFPACK_TOKEN` override, with the Linux fallbacks in section 6.
5. `task_*` tools become thin SDK wrappers.
6. Mesh and file-sync commands are deleted now. A `backup` machine command comes later.
7. The work verbs are `start` and `release`, on `/hold` (confirmed in the fold-in against `02-work-item.md`).
