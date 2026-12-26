# 0008. `@wolfpack/kb` store boundary


Now: `@wolfpack/kb` was split into `@wolfpack/kb-core`, `kb-store` (the store; `packages/kb-store/src/store`), `kb-read` and `kb-curate` (the librarian; `packages/kb-curate/src/librarian`). The shims and the `@wolfpack/kb/*` barrels named here are gone.
Status: accepted (task `work-wolfpack-SwN5EGJ`, feature F8). F8 uses decision numbers 0007-0013.

## Context

Doc 09 section 2 splits `@wolfpack/kb` into store, curate and read, so that one module owns the on-disk KB. Before the split,
curate (`src/librarian`) wrote entry files, sections, versions and the ledger from many places.

## Decision

1. **Storage rule.** Everything under `<kbBase>/domains/<d>/**` (entries, `_registry.md`, `_digest.json`, `INDEX.md`), the
   den-local `sections/_sections.json`, the ledger, `versions/`, the rebuild journal, the writer lock, the curator lease and the
   git commit of `kbBase` is storage. It lives in `packages/kb-store/src/store`. `store/index.ts` is the only surface curate and read
   import (`store/entries.ts` holds `readEntryFile`, `writeEntryFile`, `listEntryIds`, `listEntries`, `listDomainDirs`).
2. **Ops-state is not storage.** Progress, drain, backoff, observability dumps, last-sweep, park attempts, the embed vector cache,
   the llm-split cache, ancestor judged/created files, the work-links queue and rebuild plan files are curator state: nobody but
   the curator and its status pages reads them, and losing them loses nothing. One module, `librarian/curator-state.ts`, writes
   them. Intake `_bad`/`_processed`/receipts and park moves are lane state under the ops root and stay in curate
   (`intake.ts`, `park.ts`, `commit.ts`), each marked `// boundary-allow: paths: <what it may touch>`.
3. **Physical move with shims.** Moved modules leave one-line `export *` shims at their old `librarian/` paths so
   `@wolfpack/kb/librarian` (now `@wolfpack/kb-curate/librarian`) importers (hubd, workerd, harness, memory) keep working. Inside curate and read nothing imports a
   shim: every internal import goes to `../store/index.js`. External importers use the `@wolfpack/kb/librarian` (now `@wolfpack/kb-curate/librarian`) barrel, which re-exports from `../store/index.js`. Shims with no importer are deleted; three remain (`lock`, `rebuild-commit`, `versions`) because `cli.ts` still imports them, and they go when it is retargeted. `./store` is a new
   package export.
4. **`librarian/domains.ts` stays put** because F5 is editing it with `shared/domain-registry.ts`. It is not re-exported from
   store (store imports nothing from curate); curate imports it directly. Its INDEX/digest writes are the one debt entry.
5. **Store imports nothing from curate.** Where a store module needed a curate helper (`readEntryMarkdown`, `entrySummary`,
   `historyLines`, `renderEntry`, `cosine`) the helper moved into store, and the rebuild commit reads a structural
   `RebuildCommitPlan` (`store/rebuild-types.ts`) that curate's `RebuildPlan` satisfies.
6. **Reads go through store too.** Listing and reading entry files, the domain list, change stamps (`entriesDirStamp`,
   `sectionsFileStamp`, mtime and SHA-1 of the sections file), the digest file, the rebuild journal and restore points are store
   functions (`store/entries.ts`, `store/rebuild-commit.ts`). They tolerate a file vanishing between listing and reading.
   `librarian/rebuild-recover.ts` stays in curate because it re-renders the registry, digest and INDEX through `domains.ts`; its
   journal operations are store calls and its failure counters are ops-state.
7. **Enforced by `src/store/boundary.test.ts`:**
   - curate and read import only `store/index.js`: no shim path, no deeper store path, by `from`, bare `import`, `export ... from`,
     dynamic `import()` or `require()`; a non-literal `import()`/`require()` needs a marker;
   - any file that imports `fs`, `fs/promises` or `child_process` (with or without `node:`, any form, aliased or `import * as`) or
     calls `atomicWrite` must carry a `// boundary-allow:` or `// boundary-debt:` line comment in the file header (the leading `//`
     lines), and a marked file must still touch the disk;
   - ban `createRequire`, `process.binding` and `mainModule`; every engine write helper (`atomicWrite`, `writeModelTable`, the usage and ingest appenders, the writer lock) counts as a disk write; a named re-export shim (`export { x } from "../store/…"`) is a shim like `export *`;
   - the debt list and the allow list are asserted literally, so adding either needs a test edit.

## Known debt

One file: `librarian/domains.ts` (renders `INDEX.md` and `_digest.json` itself; moves behind store once F5 is done). The allow
list is for ops, lane, mirror and model state only, and each marker names the paths the file may touch: `curator-state` (the one writer and reader of ops-state: backoff, drain, progress, embed cache, work-link queue, plans, lane heads and listings), `intake`, `park` and `commit` (inbox lanes and receipts), `embed-onnx` (local model load), `sync/kb-sync` (mirror dir) and two fixture builders. It grows only with a visible edit of the pinned list in `boundary.test.ts`. The `_ancestor-judged.json` and
`_ancestor-created.json` files still sit next to `_sections.json` (read and written through curator-state).

## Update 2026-12-18

The unused `librarian/observability.ts` was deleted (work-wolfpack-DyrrkNN). Observability dumps named in the ops-state rule above are no longer written by a dedicated module.
