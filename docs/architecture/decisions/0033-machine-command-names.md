# 0033. Machine command names follow the F3 table; the installer URL waits for the hub

Status: accepted (work-wolfpack-hsWKiSN, feature work-wolfpack-Uf2EpVn, F12 task 9; owner of the feature decided 2 Dec 2026).

## Context

The CLI's machine verbs send `rotate`, `update.apply` and `update.rollback` (the F3 command table, `docs/architecture/cli-commands.md`). workerd's kinds were `key.set`, `key.remove` and `update.run`. `logs.fetch` and `wolves.restart` already matched.

## Decision

1. **The F3 table is canonical.** `rotate`, `update.apply` and `update.rollback` are command kinds in the protocol, with `logs.fetch`, `wolves.restart` and `workerd.restart`. `key.set`, `key.remove` and `update.run` stay accepted aliases until F18, because the hub and console may still send them. hubd and console are not touched.
2. workerd runs `update.apply` with the existing `update.run` handler (and advertises both). `rotate` and `update.rollback` have no implementation behind them: workerd answers a structured `unsupported` result (a new result code) and does not advertise them, so the hub answers `not_sent_unsupported` for a machine that never claimed them.
3. **Installer URL and hub install route are out of F12.** `machine add` prints `<installer> --pair machine:<name> --code <code>`, where the installer command is the config value `WOLFPACK_INSTALLER_CMD`; with none set it prints a marked placeholder. No URL is hardcoded. Follow-up: the hub install route (F5) publishes the real one-liner.
4. `wolf add` is a pack write; the paired machine starts the wolf when it syncs the new pack revision. No command is sent. It fails fast with `machine_offline` when the machine's link is offline.

## Consequences

- The protocol package gains three kinds and one result code (additive). The hub's `COMMAND_TIMEOUT_MS` table has entries for the new kinds.
- Remove the aliases at F18.
