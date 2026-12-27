# 0033. Machine command names follow the F3 table; the installer URL waits for the hub

Status: accepted (work-wolfpack-hsWKiSN, feature work-wolfpack-Uf2EpVn, F12 task 9; owner of the feature decided 2 Dec 2026). Since work-wolfpack-JqZGgBO `update.apply` is removed: the CLI sends `update.run`.

## Context

The CLI's machine verbs send `rotate`, `update.apply` and `update.rollback` (the F3 command table, `docs/architecture/cli-commands.md`). workerd's kinds were `key.set`, `key.remove` and `update.run`. `logs.fetch` and `wolves.restart` already matched.

## Decision

1. **The F3 table is canonical.** `rotate`, `update.apply` and `update.rollback` are command kinds in the protocol, with `logs.fetch`, `wolves.restart` and `workerd.restart`. `key.set`, `key.remove` and `update.run` stay accepted aliases until F18, because the hub and console may still send them. hubd and console are not touched.
2. workerd runs `update.apply` with the existing `update.run` handler (and advertises both). `rotate` and `update.rollback` have no implementation behind them: workerd answers a structured `unsupported` result (a new result code) and does not advertise them, so the hub answers `not_sent_unsupported` for a machine that never claimed them.
3. **The install route is F12's (F5 is closed).** Minimal hubd surface, reusing the existing pairing machinery:
   - `GET /v1/install` (`hubInstall`, public like `hubPair` and the pairing page; it carries no secret and names no host) serves a POSIX shell script. It takes `--hub <url> --code <code>` and runs `workerd pair`, which redeems the code through the existing `POST /v1/pair`.
   - `POST /v1/tokens/pairing-codes` (`hubMintPairingCode`) takes an optional `scope: "machine:<id>"`. With a scope the handler requires an owner device (403 otherwise; a machine not in the pack is 400) and mints a scope-bound worker code. Without it the route is unchanged (any console or browser device mints a browser code). The route stays `DEVICE_UP` in `scope-policy.ts`; the owner check for the scope is in the handler, as for `hubIssueToken`. `hubInstall` is public, so it is not in the scope table.
   - `machine add` mints the `machine:<name>` code and prints `curl -fsSL <hub>/v1/install | sh -s -- --hub <hub> --code <code>`. The hub URL is `--hub-url`, else `WOLFPACK_PUBLIC_HUB_URL`, else the hub the CLI talks to. Nothing is hardcoded.
   - Hardening: `machine add` refuses plain http unless the host is on a private network, refuses a loopback or socket hub URL without `--hub-url`, and single-quotes the URL and code in the printed line (URL characters limited to `A-Za-z0-9._:/-`). The mint route checks the caller before it reads the body. The script checks it has a value for each flag, and notes that the code is visible in `ps` while it runs (single-use, 10 minutes).
   - `update.apply` takes no `version` until pinned versions exist; `update apply --version` is refused by the CLI.
   - Not built: the script does not install workerd itself; it stops with exit 3 and a message when `workerd` is not on the PATH. Follow-up: fetch and install the workerd release (the update channel) from the script.
4. `wolf add` is a pack write; the paired machine starts the wolf when it syncs the new pack revision. No command is sent. It fails fast with `machine_offline` when the machine's link is offline.

## Consequences

- The protocol package gains three kinds and one result code (additive). The hub's `COMMAND_TIMEOUT_MS` table has entries for the new kinds.
- Remove the aliases at F18.
