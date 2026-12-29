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
   (`intake.ts`, `park.ts`, `commit.ts`), each listed with the paths it may touch (rule 7).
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
7. **Enforced by lint** (`pnpm lint`; entries `kb-curate-*` in `packages/lint-rules`, listed in its `rules.md`), over every
   non-test file of `packages/kb-curate/src/librarian`:
   - no import of a deeper store path or a relative `store/` path, in any import form, and no computed `import()`/`require()`
     (one exception, `embed-onnx`); `pnpm check:shims` fails new re-export shims;
   - no `createRequire`, `mainModule` or `process.binding`;
   - `fs` and `fs/promises` only in the listed files (type-only imports are fine); `child_process` nowhere;
   - `atomicWrite` only in `commit`, `curator-state` and `domains`; the engine's other write helpers and its `appendLedger` nowhere;
   - each exception is a table entry with a reason, so adding one is a visible edit of the table.

## Known debt

One file: `librarian/domains.ts` (renders `INDEX.md` and `_digest.json` itself; moves behind store once F5 is done). The allow
list is for ops, lane, mirror and model state only, and each table entry names the paths the file may touch: `curator-state` (the one writer and reader of ops-state: backoff, drain, progress, embed cache, work-link queue, plans, lane heads and listings), `intake`, `park` and `commit` (inbox lanes and receipts), `embed-onnx` (local model load), and a fixture builder. It grows only with a visible edit of the lint tables. Lint does not notice an exception that is no longer needed: remove it with the last disk access. The `_ancestor-judged.json` and
`_ancestor-created.json` files still sit next to `_sections.json` (read and written through curator-state).

## Update 2026-12-18

The unused `librarian/observability.ts` was deleted (work-wolfpack-DyrrkNN). Observability dumps named in the ops-state rule above are no longer written by a dedicated module.
