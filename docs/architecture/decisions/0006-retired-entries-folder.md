# 0006. Retired entries: an indexed `retired/` folder, synced to the mirror

Status: accepted (task `work-wolfpack-U94V704`, feature F8). Follows 0005; reconcile if another task takes 0006.

## Context

Doc 09 section 11: retired entries are kept forever, hidden but still searchable, never purged automatically. Until now retire moved the
file to `versions/<id>/<ts>-retired.md`, where neither the hub search nor the mirror's lexical search (over `INDEX.md`) sees it. Signed
default Q6: retired entries live in an indexed `retired/` folder.

## Decision

1. **Layout** (per domain, under `kb/base/domains/<d>/`): `retired/<id>.md` is the retired entry with frontmatter `status: retired`,
   `retiredAt: <ISO>`, `retiredReason: "<text>"` (namespaced so an entry's own `reason:` survives; the old name `reason:` is still read) and, when a survivor is known, `retiredInto: <id>`. `RETIRED.md` is its index, rows in the
   `INDEX.md` format (`- [[id|title]] — summary`) so the mirror search reads both with one parser. `INDEX.md`, `entries/`, the digest, the
   registry and `_sections.json` never list a retired entry; graph, `kb_access` and listings are unchanged.
2. **The `versions/` snapshot stays.** Retire still writes `versions/<id>/<ts>-retired.md` (its `retiredInto` readers are unchanged) and the
   `entry_retired` ledger event. `retired/` is the searchable home; `versions/` is history.
3. **Sync.** `retired/<id>.md` and `RETIRED.md` are added to `KB_COMMIT_PATH` (the hub writer queue) and `KB_SYNC_PATH` (the revision and sync
   walkers). Wolves therefore carry them, so the offline fallback can search retired entries with `includeRetired`.
4. **Search.** `POST /v1/kb/search` with `includeRetired: true` also embeds `retired/` and marks those hits `status: "retired"`; a live hit
   has no `status`. The mirror fallback reads `RETIRED.md` the same way. Default: retired entries are excluded.
5. **Store API** (`store/retired-entries.ts`): `retireEntryFile`, `readRetired`, `listRetired`, `restoreRetired` (move back as `status: live`;
   ledger and membership are the caller's, for F8-8), `renderRetiredIndex`, `planRetiredFiles` (the files of a retirement for a caller going
   through the hub queue) and `migrateRetiredFromVersions`.
6. **Hub retire** (`hubd kb-retire` against a running hub) sends `retired/<id>.md` and `RETIRED.md` in the same atomic commit as the delete.
7. **Purge** is not built. It will be a separate owner action with a preview.
8. **Migration of already-retired entries** is explicit and owner-run: `migrateRetiredFromVersions(roots, domain, { dryRun })` indexes each
   `versions/<id>/<ts>-retired.md` with no `retired/<id>.md` and no live entry. Idempotent. The hub does not run it at startup.
9. **Recovery rule.** `retired/` is the truth and `RETIRED.md` a projection. A retire writes `retired/<id>.md` first (kept if already there, so `retiredAt` stays the first), then removes the live file, then rebuilds `RETIRED.md`; `retireEntries` rebuilds it for every domain named in a run, `notFound` ids included, so re-running the same retire heals any crash. `rebuildRetiredIndex(roots, domain)` is the manual repair. A live file with the same id beats the retired copy in search (hub and mirror). A restore that crashed after writing the live file finishes on the next call.
10. **Anchors.** A retired file keeps its `anchor:` for history. `restoreRetired` throws when another live entry holds the anchor; the migration skips and reports such a snapshot (`skipped`). `excludeAnchored` also drops retired anchored entries, as it does live ones.

## Consequences

Old retirees stay unsearchable until the owner runs the migration. A restore that follows F8-8 must append its own ledger event and place
the entry in a section. `RETIRED.md` is rewritten whole on each retire (cost grows with the retired count, fine at KB scale).
