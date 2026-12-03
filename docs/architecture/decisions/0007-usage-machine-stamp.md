# 0007. Usage rows are stamped at the turn boundary; the machine id comes from the hub host id

Status: accepted (F10-3, `work-wolfpack-o7gNxVK`). Implements the stamping part of 10-usage.md sections 2-4 (frozen); this record covers the choices that doc leaves open.

## Context

Usage rows need `machine`, `workspace` and `item`. Engine step rows are written by the engine at call time, so they can be stamped when appended. Chat rows (main and subagent) are not: they are read from the session stores by a debounced ingest some seconds after the turn. By then the thread may be bound to another item.

## Decision

- **Snapshot at the boundary, apply at ingest.** At each turn end wolfd records `{session: conv-<id>, machine, workspace, item, at}` in a stamp registry (`packages/usage/src/stamp.ts`, file `<den>/factory/usage-stamps.json`, last 20 snapshots per session and 500 sessions, so a wolfd restart before the ingest loses nothing). The ingest applies to each new row the snapshot of the first boundary at or after the row's `ts` (else the latest for that session, only when the row is within 60 s after it, the ingest debounce; a later row stays unstamped rather than take a previous turn's binding). Rows already in the ledger are never rewritten; fields a row already carries are kept.
- **Subagents** are pinned at spawn: the child conversation maps to the parent's item (the one resolved for the spawn), the child's cwd and the machine, for all its rows.
- **Engine step rows** take machine, workspace and item from an injected `usageStamp` provider (`machine` defaults to the machine id). Their `step` is unchanged.
- **`thread` stays unset.** Thread identity waits on F13; F10-11 resolves old rows from `conv-<id>` at read time.
- **Machine id** has one accessor, `machineId()` in `@wolfpack/usage`: `WOLFPACK_MACHINE_ID`, else the OS hostname. workerd sets the variable for every wolfd it spawns from the hub host id (`hub.json` `hostId`) when paired.

## Consequences

- The hostname fallback (an unpaired or standalone wolfd) is the OS hostname, for example `lukas-macbook-pro`. The pack key for the same machine (for example `Mac`) is different, so those rows do not join `/v1/machines` or presence until the key is the same string. F12's `local.yaml` `machine` is the later source and replaces the env/hostname chain.
- A turn that ends but whose rows are ingested after a binding change still gets the boundary's item. A row older than every kept snapshot gets the earliest one kept. A row more than 60 s newer than the latest snapshot is left unstamped.
- Rows from before this change stay unstamped.
