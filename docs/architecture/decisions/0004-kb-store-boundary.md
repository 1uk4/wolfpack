# 0004. `@wolfpack/kb` store boundary

Status: accepted (task `work-wolfpack-SwN5EGJ`, feature F8). Number 0004 chosen because F8-4 may add 0003; reconcile on merge.

## Context

Doc 09 section 2 splits `@wolfpack/kb` into store, curate and read, so that one module owns the on-disk KB. Before the split,
curate (`src/librarian`) wrote entry files, sections, versions and the ledger from many places.

## Decision

1. **Storage rule.** Everything under `<kbBase>/domains/<d>/**` (entries, `_registry.md`, `_digest.json`, `INDEX.md`), the
   den-local `sections/_sections.json`, the ledger, `versions/`, the rebuild journal, the writer lock, the curator lease and the
   git commit of `kbBase` is storage. It lives in `packages/kb/src/store`. `store/index.ts` is the only surface curate and read
   import (`store/entries.ts` holds `readEntryFile`, `writeEntryFile`, `listEntryIds`, `listEntries`, `listDomainDirs`).
2. **Ops-state is not storage.** Progress, drain, backoff, observability dumps, last-sweep, park attempts, the embed vector cache,
   the llm-split cache, ancestor judged/created files, the work-links queue and rebuild plan files are curator state: nobody but
   the curator and its status pages reads them, and losing them loses nothing. One module, `librarian/curator-state.ts`, writes
   them. Intake `_bad`/`_processed`/receipts and park moves are lane state under the ops root and stay in curate
   (`intake.ts`, `park.ts`, `commit.ts`), each marked `// boundary-allow: <why>`.
3. **Physical move with shims.** Moved modules leave one-line `export *` shims at their old `librarian/` paths so
   `@wolfpack/kb/librarian` importers (hubd, workerd, harness, memory) keep working. They are retargeted to `@wolfpack/kb/store`
   in a later task. `./store` is a new package export.
4. **`librarian/domains.ts` stays put** (and is re-exported from store) because F5 is editing it with
   `shared/domain-registry.ts`. Its INDEX/digest writes are listed as debt.
5. **Store imports nothing from curate**, except that re-export of `domains.ts`. Where a store module needed a curate helper
   (`readEntryMarkdown`, `entrySummary`, `historyLines`, `renderEntry`) the helper moved into store.
6. **Enforced by `src/store/boundary.test.ts`:** curate and read import only `store/index.js`; a file that calls `node:fs` write
   functions or `child_process` must carry `// boundary-allow:` (lane, ops-state, mirror, fixtures) or `// boundary-debt:`. The
   debt list is asserted literally and may only shrink.

## Known debt

Seven files still write storage directly: `domains.ts`, `groups.ts`, `rebuild-commit.ts`, `rebuild-plan-file.ts`,
`rebuild-recover.ts`, `reorg.ts`, `sweep-strip.ts`. Curate also still reads `entries/` directly in several places (reorg, rebuild,
retire, split-fat listings); only writes and imports are enforced. `rebuild-commit.ts` stays in curate because it takes a
curate `RebuildPlan` type.
