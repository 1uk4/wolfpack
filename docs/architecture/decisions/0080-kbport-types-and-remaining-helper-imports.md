# 0080: `KbPort` lives in memory; its KB-backed build lives in kb; the pure helpers live in the leaf package `@wolfpack/kb-core`


Now: `@wolfpack/kb` was split into `kb-core` (pure helpers, schemas), `kb-store`, `kb-read` (`createKbPort` is in `packages/kb-read/src/client/port.ts`) and `kb-curate`. Read `@wolfpack/kb`, `packages/kb/src/...` below as the matching kb-* package.
Status: accepted; the helper-import deviation is closed (work-wolfpack-cSPdXPX F9b-2; closed in work-wolfpack-5m3Iw1E F9b-6)

## Context

08-memory.md §2 says `@wolfpack/memory` has no KB imports and reaches the KB through an injected `KbPort { nearest, lint, submit }`. The owner signed "no runtime KB imports". Memory had about 30 runtime imports of `@wolfpack/kb` in 25 files. Only a few of them are KB *service* calls (search, lint, emit). The rest are pure vocabulary and helpers (work stage and role functions, hashing, path guards, lint scrubbers). Removing all of them needs a new leaf package, which is more than F9b-2.

## Decision

- **Port types** live in memory: `packages/memory/src/kb-port/kb-port.ts` (`KbPort`, `NearestQuery`, `NearestHit`, `LintInput`, `SubmitInput`, `SubmitReceipt`, `nearestHits`), exported from `@wolfpack/memory`. The port started with three methods (`nearest`, `lint`, `submit`); `receipts` (F9b-4, decision 0082) and `check` (F9b-5, decision 0084) were added. No helper goes through it.
  - `nearest(q): Promise<NearestHit[]>`: a hint. `nearestHits` turns a throw into an empty list, so a failing or empty `nearest` never blocks a submit.
  - `lint(input): LintFinding[]`: the KB's contribution lint.
  - `submit(input, onSkip): SubmitReceipt | null`: wraps today's emit path (an inbox file the hub feeder delivers). `SubmitInput` is still the KB emit shape; F9b-3 types the body and F9b-5 moves the crawl client onto `submit`.
- **The KB-backed build** is `createKbPort({ roots, hub })` in `@wolfpack/kb-read/client` (now `packages/kb-read/src/client/port.ts`). It returns an object of the port's shape without importing memory, so kb stays below memory. `nearest` is hub search first (`POST /v1/kb/search`), the mirror's lexical search when the hub is unreachable or unset.
- **The wolf runtime supplies it**: `kbPortFor(roots, env)` in `packages/harness/src/memory/kb-port.ts` (hub target from the wolf's env). wolfd's consolidation, the memory extension's graduation tools and hubd's graduation job pass it in. The memory CLI is a composition root and builds its own.
- **Required where it is used.** `PromoteOptions.kb`, `previewGraduation` / `prepareGraduation` / `confirmGraduation` `kb`, and `distillTopic(engine, input, kb)` take the port. `consolidateSession` takes `kb` and throws when it would promote without one. `existingFor(kb, domain, input)` replaces the roots-and-hub form.
- **Memory's own tests** run with `memoryKb()` (no KB on disk) or `kbFor(roots)` (a real port over temp roots) from `src/testing/kb.ts`.
- **Behaviour is unchanged** for the same inputs: same lint, same emit, same search order.

## Deviation closed: the helpers moved to `@wolfpack/kb-core` (F9b-6)

`@wolfpack/memory` had about 30 runtime imports of pure helpers from `@wolfpack/kb` (hashing, safe segments, paths, lint scrubbers, the secret scan, the work-stage vocabulary, the domain registry read). They are now in the leaf package `@wolfpack/kb-core` (`packages/kb-core`). The name says what it is: the KB's core vocabulary, below both kb and memory.

- **Depends on** `@wolfpack/protocol` and `@wolfpack/work` only (plus `yaml`, `zod`). Neither `@wolfpack/kb` nor `@wolfpack/memory` is a dependency of it.
- **What moved** (code unchanged): the contribution, event, registry, oracle and digest schemas; the knowledge and work schemas (`WorkItem`, stage and role functions, `KB_WORKSPACE`); `hash`, `paths`, `safe-path`, `knowledgeLint` (scrubbers and findings), `workLinks`, `retired`, `section-edit`, `secrets`, `secret-scan`, `domain-registry`, `topicQuality`, and the engine's `registry-paths` (the engine re-exports `wolfpackRegistryDir` and `cliDomainsFile`) and `KB_TITLE_MAX` (the engine re-exports it). The port's shapes (`CheckQuery`, `CheckResult`, `ReceiptsQuery`, `ReceiptsResult`, `EmitDeltaInput`, `WorkQuery`) and `isTrivialRepromote` (with its emitted-body path) moved too, so memory names them without kb.
- **kb's public API is unchanged.** The old files in `packages/kb/src/shared`, `schema` and `client` are one-line re-exports, so `@wolfpack/kb/shared` (now `@wolfpack/kb-core` or `kb-store/shared`), `/client` and `/schema` export the same names, and callers outside kb and memory did not change.
- **Stayed in kb**: all service code (`emitDelta`, `readReceipts`, `checkContributions`, `createKbPort`, `work-store`, `work-ops`, search, the librarian, the store). `work-store.ts` is untouched.
- **Memory** imports no `@wolfpack/kb` except in its two standalone CLI composition roots, `cli.ts` and `crawl/cli.ts` (they build the port with `createKbPort`), in `testing/kb.ts`, and in two tests (`distill.test.ts`, `crawl/hub.test.ts`), which use the real kb for fixtures. `crawl/cli.ts` loads it with a dynamic `import("@wolfpack/kb/client")` (for `createKbPort`); that dynamic import, `testing/kb.ts` and the two fixture tests are the only remaining kb references besides `cli.ts`'s static import. Lint (the `memory-*` entries of `packages/lint-rules`) also fails on a delivery symbol in a file that imports kb dynamically. `@wolfpack/kb` therefore stays in memory's `dependencies` for those files only; since the split, the lint entry `memory-kb-read` lets only `cli.ts` and `consolidation/kb-port.ts` import `@wolfpack/kb-read`. There are no type-only imports of kb left in library code.

## Consequences

- Distill, graduation and the promote pass reach nearest, lint and submit only through the port; there is no file-writing escape hatch in the port.
- `isTrivialRepromote` reads the den's emitted-body copy directly; it moved with the helpers into `@wolfpack/kb-core` (F9b-6).
- Callers outside memory that promote or graduate must pass a port (`kbPortFor`); an old caller without one fails loudly at promote, never silently drops contributions.
