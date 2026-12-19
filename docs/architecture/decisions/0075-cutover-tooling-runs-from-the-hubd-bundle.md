# 0075: Cutover tooling runs from the hubd bundle

Status: superseded (#200, work-wolfpack-B5jB0kf, work-wolfpack-DyrrkNN): the cutover tooling (`hubd cutover`, `wolfpack cutover dens`) is deleted; the record stays as history. Was: accepted (work-wolfpack-4sCA9Uv, F18).

## Context

The cutover moves a legacy hub's data into the new layout. It must run on the host that owns the hub data. That host has only the hubd release bundle (`node <release>/hubd.mjs …`, run as the hubd user); the `wolfpack` CLI is not installed there. The dens live on a different machine, which does have the CLI.

## Decision

- The library lives in `packages/hubd/src/cutover/`: snapshot (tar plus sha256 plus manifest in a backup dir), verify (re-hash), a live-source probe (pid or lock file naming a live process, a TCP connect to the hub port, a fresh ledger mtime), a step registry, a state file in the backup dir, and `apply`.
- It is exposed as `hubd cutover {snapshot,plan,apply,verify}` in the hubd bundle. No new top-level package.
- `wolfpack cutover …` is a thin wrapper that calls the same hubd entry point (the CLI already depends on `@wolfpack/hubd`, so the dependency guard is unaffected).
- The den step runs on the machine that owns the dens, through `wolfpack cutover dens …`, not on the hub host.
- Rules: `plan` is `apply --dry-run` and writes nothing. `apply` refuses without a backup that re-verifies and refuses while the source looks live. A second `apply` skips every step (each step's `check()` reads the disk). Nothing deletes; originals stay until the later cleanup task.
- A step is `{name, check, plan, run}` in its own file under `steps/`, added to the registry with one line.

## Consequences

- One implementation, two entry points; tests run against the library with temp-dir fixtures.
- The hub host needs nothing installed beyond the hubd bundle.
- The wrapper adds no logic, so it needs no tests of its own.
