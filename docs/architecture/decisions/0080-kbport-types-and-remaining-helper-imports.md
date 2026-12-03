# 0080: `KbPort` lives in memory; its KB-backed build lives in kb; helper imports remain (scoped deviation)

Status: accepted for the port; the helper-import part is a **deviation, not settled** (work-wolfpack-cSPdXPX F9b-2; closes in work-wolfpack-5m3Iw1E F9b-6)

## Context

08-memory.md §2 says `@wolfpack/memory` has no KB imports and reaches the KB through an injected `KbPort { nearest, lint, submit }`. The owner signed "no runtime KB imports". Memory had about 30 runtime imports of `@wolfpack/kb` in 25 files. Only a few of them are KB *service* calls (search, lint, emit). The rest are pure vocabulary and helpers (work stage and role functions, hashing, path guards, lint scrubbers). Removing all of them needs a new leaf package, which is more than F9b-2.

## Decision

- **Port types** live in memory: `packages/memory/src/kb-port.ts` (`KbPort`, `NearestQuery`, `NearestHit`, `LintInput`, `SubmitInput`, `SubmitReceipt`, `nearestHits`), exported from `@wolfpack/memory`. The port started with three methods (`nearest`, `lint`, `submit`); `receipts` (F9b-4, decision 0082) and `check` (F9b-5, decision 0084) were added. No helper goes through it.
  - `nearest(q): Promise<NearestHit[]>`: a hint. `nearestHits` turns a throw into an empty list, so a failing or empty `nearest` never blocks a submit.
  - `lint(input): LintFinding[]`: the KB's contribution lint.
  - `submit(input, onSkip): SubmitReceipt | null`: wraps today's emit path (an inbox file the hub feeder delivers). `SubmitInput` is still the KB emit shape; F9b-3 types the body and F9b-5 moves the crawl client onto `submit`.
- **The KB-backed build** is `createKbPort({ roots, hub })` in `@wolfpack/kb/client` (`packages/kb/src/client/port.ts`). It returns an object of the port's shape without importing memory, so kb stays below memory. `nearest` is hub search first (`POST /v1/kb/search`), the mirror's lexical search when the hub is unreachable or unset.
- **The wolf runtime supplies it**: `kbPortFor(roots, env)` in `packages/harness/src/memory/kb-port.ts` (hub target from the wolf's env). wolfd's consolidation, the memory extension's graduation tools and hubd's graduation job pass it in. The memory CLI is a composition root and builds its own.
- **Required where it is used.** `PromoteOptions.kb`, `previewGraduation` / `prepareGraduation` / `confirmGraduation` `kb`, and `distillTopic(engine, input, kb)` take the port. `consolidateSession` takes `kb` and throws when it would promote without one. `existingFor(kb, domain, input)` replaces the roots-and-hub form.
- **Memory's own tests** run with `memoryKb()` (no KB on disk) or `kbFor(roots)` (a real port over temp roots) from `src/testing/kb.ts`.
- **Behaviour is unchanged** for the same inputs: same lint, same emit, same search order.

## Deviation: runtime helper imports remain

`@wolfpack/memory` still imports these from `@wolfpack/kb` at runtime, so the criterion "no runtime KB import" is **not met yet**. They are pure helpers, not KB service calls, except the last row. Their removal (a leaf package, for example `@wolfpack/kb-core`) is tracked as follow-up work-wolfpack-5m3Iw1E (F9b-6), after F9b-5. This record is not the place that settles it; F9b-6 closes the deviation.

| File | Runtime symbols from `@wolfpack/kb` |
|---|---|
| `absorbed.ts` | `contentHash` |
| `den-reconcile.ts` | `contentHash`, `inboxDir`, `receiptsDir` |
| `den.ts` | `assessTopic` |
| `distill.ts` | `isTrivialChange`, `isTrivialRepromote` (reads the emitted-body copy under the den's KB lane), `contentHash`, `hashTag`, `safeSegment`, `deployStatusLines`, `dropDeployStatusLines`, `describeFindings`, `hardFindings`, `scrubCommitHashes`, `scrubDeployStatus`, `stripDetailHeading`, `stripLedeRepeat` |
| `consolidate.ts` | `isSafeSegment` |
| `schemas.ts` | `toTopicId` |
| `observer/domain-context.ts` | `readDomainRegistry` |
| `crawl/emit.ts` | `secretFindings` (the secret scan, added in F9b-5: a refused entry is never submitted; one function shared with hubd, which moved with it into `@wolfpack/kb/shared`) |
| `index.ts`, `work/graduate.ts` | `scanSecrets`, `scanSecretsForCrawl`, `looksSecretForCrawl` (the same scan; memory re-exports them) |
| `cli.ts`, `crawl/cli.ts` | `createKbPort` (composition roots of the two standalone CLIs) |
| `work-memory.ts` | `isComplete`, `roleOfWorkKind`, `phaseOfWorkStage` |
| `work-record.ts` | `isCompleteStage`, `roleOfWorkKind` |
| `work/graduate.ts` | `isComplete`, `isReadyToGraduate`, `isGraduatable`, `roleOfWorkKind`, `deliveredBullets`, `mergeDelivered`, `parseKbNotes`, `resolveRetiredIds` |
| `work/binding.ts` | `roleOfWorkKind` |
| `work/workspace.ts` | `isComplete`, `phaseOfWorkStage`, `roleOfWorkKind` |
| `work/stage-sync.ts` | `followsIntoActiveStage` |
| `work/final-pass.ts` | `roleOfWorkKind` |
| `work/stage-detection.ts` | `isComplete`, `KB_WORKSPACE`, `phaseOfWorkStage`, `roleOfWorkKind`, `stageNameOfPhase` |
| `work/ship-distill.ts` | `isCompleteStage`, `kindOfRole`, `roleOfWorkKind` |
| `work/compact.ts` | `roleOfWorkKind` |
| `work/selector.ts` | `isBindable`, `KB_WORKSPACE`, `phaseOfWorkStage`, `roleOfWorkKind`, `stageNameOfPhase` |
| `work/rollup.ts` | `roleOfWorkKind`, `demoteHeadings` |

Type-only imports (allowed until F9b-6): `kb-port.ts` (`EmitDeltaInput`, `LintFinding`, `CheckQuery`, `CheckResult`), `orchestrator.ts`, `cli.ts`, `prompt-context.ts`, `crawl/emit.ts` (`KbRoots`, `Contribution`), `crawl/consolidate.ts` and `crawl/run.ts` (digest types), and `WorkItem`, `WorkEvent`, `WorkId`, `WolfId`, `WorkQuery`, `Phase`, `WorkspaceShape`, `DeliveredBullet` in `work-memory.ts`, `work/*.ts`.

The scan rows are the F9b-5 addition to the list; F9b-6 removes them with the rest. What F9b-5 does pin, in `packages/memory/src/kb-boundary.test.ts`: memory imports no delivery symbol (`emitDelta`, `tryEmitDelta`, `readReceipts`, `checkContributions`, `renderContribution`, `contributionFileName`, `postContribution`), and builds a port only in the two CLI entry files.

Because of this, `@wolfpack/kb` stays in memory's runtime `dependencies` for now; the lockfiles are unchanged.

## Consequences

- Distill, graduation and the promote pass reach nearest, lint and submit only through the port; there is no file-writing escape hatch in the port.
- `isTrivialRepromote` still reads a KB-lane file directly; it moves with the helpers in F9b-6.
- Callers outside memory that promote or graduate must pass a port (`kbPortFor`); an old caller without one fails loudly at promote, never silently drops contributions.
