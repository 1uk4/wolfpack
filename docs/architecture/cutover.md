> **Superseded.** The cutover tooling this page describes (`hubd cutover`, `wolfpack cutover dens`, the pack-import, work-import and kb-backfill steps) was deleted in #200 (work-wolfpack-B5jB0kf). The page is kept as a record of the F18 cutover; do not follow it as a procedure.

# Cutover (F18)

Status: Stub. Filled in as built by F18-13.

F18 is the cutover release: one release makes `/v1` the only contract, at 1.0.0. It ships in two parts. Part 1 completes the new hub, adds the migration tooling and the release plumbing, and leaves the legacy routes answering on switch day. Part 2 deletes the legacy routes and tags 1.0.0. Rollback is the previous tag set plus the pre-migration snapshot. After cutover, writes to the old data are export-only.

Design references (frozen):

- [01. Workspace](../design/restructure/01-workspace.md)
- [06. Contract](../design/restructure/06-contract.md)
- [14. Build plan](../design/restructure/14-plan.md): [section 1, Phase 4: Cutover](../design/restructure/14-plan.md#phase-4-cutover) and [section 4, Risks and migration](../design/restructure/14-plan.md#4-risks-and-migration)

Decision records reserved for F18: 0075, 0076, 0077, 0078, 0079. They do not exist yet.

## Steps

Two sequences run on switch day: the hub (`hubd cutover`), then each den on its own machine (`wolfpack cutover dens`). Neither deletes anything. `snapshot`, `plan` and `apply` refuse to run without `--hub-port` or an explicit `--no-port-check`. `snapshot` refuses a hub that looks live, and `apply` refuses (before any step has run) when the ledger's size or mtime differ from the snapshot: take a new snapshot. Every apply step is safe to run twice: its check reads disk only and a finished step is skipped.

### Hub: `hubd cutover snapshot | plan | apply | verify`

Always `--hub-data <dir>` (the hub data dir) and `--backup-dir <dir>` (outside the data dir). `wolfpack cutover <verb>` wraps the same command but only passes `--hub-data`, `--backup-dir`, `--hub-host`, `--hub-port`, `--no-port-check` and `--ledger-fresh-seconds`; use `hubd cutover` for the rest.

| Flag | Used by | Meaning |
|---|---|---|
| `--hub-port <n>` (with optional `--hub-host`) or `--no-port-check` | snapshot, plan, apply | required: where to probe for a live hub (refuses if one answers), or an explicit opt-out when the hub has no listener |
| `--ledger-fresh-seconds <n>` | snapshot, plan, apply | the work ledger counts as live if modified within n seconds |
| `--workerd-data <dir>` (repeatable) | plan, apply | visible workerd data dirs; apply refuses while an outbox holds `.json` entries |
| `--old-console-data <dir>` | plan, apply | the old console's data dir (graph positions) |
| `--pack-id`, `--pack-name`, `--owner` | pack-identity | identity written to `pack/pack.yaml` when missing |
| `--models-from <yaml>` | pack-identity | a `models:` block copied into pack.yaml |
| `--work-from-domains <dir>`, `--work-from-ledger <file>` | work-import | legacy work source; default is the old layout inside the hub data dir (`kb/base/domains`, `ledger/work-events.jsonl`) |
| `--work-domains a,b` | work-import | domains to import; default is every source domain that has a work dir |
| `--skip-work-import` | work-import | proceed with no legacy source |
| `--kb-receipts <dir>`, `--kb-inbox <dir>`, `--kb-librarian-ledger <file>` | kb-backfill | KB event backfill; without receipts and inbox the step is "not needed" |

**The ledger freshness check.** `plan` and `apply` refuse while `<hub-data>/ledger/work-events.jsonl` was modified less than 120 seconds ago (the default). It guards against a hub that is still writing but that the pid-file and port probes miss: started under another name, on another port, or from another host on shared storage. It only reads the file's modification time, never its contents. On switch day hubd is stopped first, so the ledger stops changing; `apply` passes without the flag once about two minutes have passed since the last write. A ledger written by an earlier cutover step does not count. On a copy, the modification time is the time of the copy unless the copy keeps file times (`tar` extract, `rsync -a`, `cp -p` keep them; plain `cp` does not), so a fresh copy can look live. After you have confirmed hubd is stopped (`systemctl is-active hubd` prints `inactive`), `--ledger-fresh-seconds 0` turns the check off. A crash in the middle of a step that touched the ledger leaves the ledger fresh with no recorded state, so the rerun looks live for 120 seconds: wait, or pass `--ledger-fresh-seconds 0` once the hub is confirmed stopped.
| `--boot-check` | verify | start the built hubd on a copy of the data dir; `/healthz` must answer 200 |

1. **snapshot**: tars the data dir into the backup dir with a sha256 manifest and record counts. Writes only to the backup dir.
2. **plan**: preflight warnings, then each pending step prints `<step>: would ...`. Writes nothing into the hub data dir or the backup dir. The one thing it creates is an os temp dir for work-import's dropped-rows list; the path is printed (`dropped-rows report dir ...`).
3. **apply**: preflight first. It refuses without a verified snapshot, while the source hub looks live, or while a visible machine outbox is not drained. Then the steps, in this order; each logs `<step>: done` or `skipped (already applied)`, and progress is kept in `<backup>/cutover-state.json`:
   - `pack-import`: `registry/registry.json` becomes `pack/pack.yaml` (machines, wolves, workspaces). Keeps registry.json. Writes the data dir.
   - `pack-identity`: fills id, name, owner and models in pack.yaml, only where missing; never overwrites. Writes the data dir and `checklist.d/pack-identity.md` (backup dir).
   - `work-import`: dry run first, then the merge of the legacy work files and ledger into the hub ledger. Refuses (stops apply) if the dry run skips any file. Appends only; writes a new `work-epoch`. The importer's own backup of the ledger and work dirs goes to `<hub-data>/backups/work-import-<stamp>/`, the marker to `<backup>/work-import.json`. The dry-run line reads `domains [acme,demo]; work files: acme 4, demo 2; file-only items to seed: 3; events to append: 0; skipped files: 0; Inbox containers: 1`: that is the per-domain counts line.
   - `kb-backfill`: the KB event backfill, when its inputs are given.
   - `carryover`: tokens, pairings, approvals and owner prefs are check-only (a corrupt file stops apply); `signing-key.json` stays in place (if absent, clients must re-pair); `graph.render-settings` is copied to `console.render-settings`; graph positions are written to `<hub-data>/graph-positions.json` when absent. **Graph positions only carry over with `--old-console-data` pointing at the old console's data dir**; without it they are lost. Writes the data dir and `checklist.d/carryover.md`.
   - `checklist`: concatenates `<backup>/checklist.d/*.md` (including `00-outbox.md`, the reminder to drain machines this host cannot see) into `<backup>/cutover-checklist.md`, one heading per step. That file is the owner's re-entry list.
   - `verify`: the checks below.
4. **verify**: re-hashes the snapshot, loads pack.yaml, compares ledger and KB counts with the snapshot, and checks the work epoch changed after work-import. Exit is an error listing the problems.

Data dir vs backup dir: pack-import, pack-identity, work-import, kb-backfill and carryover write into the hub data dir (plus `backups/work-import-<stamp>/` there). Snapshot, state, markers, checklist files and the dropped-rows report of an apply go to the backup dir.

### Dens: `wolfpack cutover dens snapshot | plan | apply | verify`

Runs on the machine that owns the dens, with the wolf stopped. Flags: `--backup-dir` (required), `--den <dir>` (repeatable) or `--wolves-root <dir>`, `--models-from <yaml>`, `--kb-base`, `--kb-ops`. Per wolf dir: snapshot (tar with sqlite `-wal`/`-shm`, sha256 manifest), then the focus-layout den migration, then the wolf.yaml `models:` block. Before the migrator runs, the old `memory/topics` tree is copied to `<den>/.pre-cutover/memory/topics`, so the originals stay. The den is snapshotted too when it lies outside the wolf dir (a symlinked den), and apply refuses without a verified den snapshot. The `.pre-cutover` copy goes to a `.tmp` and is renamed, and a partial copy is redone. Run one dens apply at a time per den (the den has no lock file to enforce it). `memory.live` and the KB roots are owner steps: they are written to `<backup>/checklist.d/dens-<wolf>.md` (set the KB roots in the wolfd service env or use hub-KB mode; the migrated den's `memory.live` is switched on by hand).

## Migrations

TODO: filled in as built by F18-13.

## Rollback

TODO: filled in as built by F18-13.

## Release notes

TODO: filled in as built by F18-13.
