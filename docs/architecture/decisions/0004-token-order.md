# 0004. Token order: the systemd credential goes above WOLFPACK_TOKEN

Status: accepted (F3-1, `work-wolfpack-3MbaO2l`). Deviates from 07-cli.md section 6, which put `WOLFPACK_TOKEN` second and the credential third (the "Open for the build" item). 07 is frozen; this record wins.

## Context

Cloud wolves on Linux hold a per-wolf, per-machine token as `LoadCredential=` (or a 0600 environment file). An inherited `WOLFPACK_TOKEN` (from a shell, a parent process or another unit) must not shadow the credential the unit was given. Environment variables also leak to child processes; a credential file does not.

## Decision

Lookup order, first hit wins:

1. `--token`.
2. A systemd credential (`$CREDENTIALS_DIRECTORY`) or `WOLFPACK_TOKEN_FILE`.
3. `WOLFPACK_TOKEN`.
4. The OS keychain: `security` on macOS; `secret-tool` on Linux only when a session bus is present.
5. A 0600 file at `$XDG_STATE_HOME/wolfpack/tokens.json`; refused if its permissions are looser.

A cloud wolf's token never goes in `wolf.yaml` or on its command line (`--token` is for interactive use). No native module: the keychain tools are shelled out to.

## Consequences

- F3 implements this order and tests that a set `WOLFPACK_TOKEN` loses to a credential file.
- `WOLFPACK_TOKEN` stays the override for interactive use and CI where no credential exists.
