# Knowledge

Status: stub, opened by F8 (`work-wolfpack-5GG324z`). F8 fills this page in as it builds; later features (F9a to F9d, F10) update it.

This page will describe the knowledge system as built: the `@wolfpack/kb` store, curate and read parts, the writer queue, the entry schema, the hub KB routes (search, settings, curation plan, owner management) and the audit. It is the as-built view. The design lives in the restructure docs, which are frozen:

- [09. Knowledge](../design/restructure/09-knowledge.md): the design for storage, the write path, settings, search, the mirror and owner management.
- [Verify 09](../design/restructure/verify/09.md): the check of doc 09 against the code before the build.
- [08. Memory](../design/restructure/08-memory.md): the boundary with Memory (`KbPort`, contributions, receipts).

Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md`.

## Library split

Task `work-wolfpack-SwN5EGJ`. `packages/kb/src` has three parts: **store** (`src/store`, surface `@wolfpack/kb/store`) owns the on-disk KB: entries, sections, ledger, versions, locks, lease and the git commit. **Curate** (`src/librarian`) is the sweep pipeline; it reaches storage only through `store/index.ts` and keeps its own ops-state in `librarian/curator-state.ts`. **Read** (`src/graph`, `src/sync`, `librarian/activity.ts`) never writes storage. Old `librarian/` paths for moved modules are re-export shims. `src/store/boundary.test.ts` enforces it, with a shrinking debt list (only `librarian/domains.ts` remains) and a pinned allow list of ops-state and lane files; curate and read read entries, the domain list and the rebuild journal through store, and nothing inside imports an old-path shim. See [0004](decisions/0004-kb-store-boundary.md).

## Entry schema (F8-5)

An entry carries `workspace` (the store's domain name; `domain:` is mirrored for older readers) and `status: live|retired` (default `live`). It has no `section` field: `_sections.json` is the only membership source, and a legacy `section:` line is used only for unlisted entries. Old files parse as workspace + live. There is no `merge.withinBatch`; the sweep takes one contribution per tick. Details: `decisions/0005-entry-schema-compat.md`.
