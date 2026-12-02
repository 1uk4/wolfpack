# Work vocabulary

Status: stub (F1a, `work-wolfpack-ILn3G2a`). Filled in as-built as the F1a tasks land.

This page describes how work vocabulary is defined in code: kinds, stages, roles, phases, and the one helper that decides whether an item is done. It is the as-built view. The design lives in the restructure docs, which are frozen:

- [01. Workspace](../design/restructure/01-workspace.md): the `@wolfpack/work` package and its place in the workspace model ("Data model changes", "One-release cutover").
- [02. Work item](../design/restructure/02-work-item.md): the item schema and what is broken today (section 8: two kinds lists, the scattered done set).
- [05. Kinds and stages](../design/restructure/05-kinds-and-stages.md): roles, phases, default stages, archived and graduated as flags.

Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md` (none yet).

## Vocabulary

The `@wolfpack/work` package is the single source of the work types: `WorkItem`, `WorkEvent`, `Stage`, kinds, roles and phases. kb, protocol and hubd import it; it imports none of them.

To be written as built (F1a-2, F1a-3, F1a-4): the exported types, the default stages and kinds, and where the old kinds lists went.

## Phases

Each stage maps to one of six fixed phases: `open`, `ready`, `active`, `waiting`, `done`, `closed`. Code reads roles and phases, never stage names.

Archived is a flag, not a stage: `Stage` in `@wolfpack/work` has no `archived` member, and `WorkItem.archived?: boolean` (absent = not archived) hides an item from boards without completing it. The kb item schema has the same optional `archived` field, and kb's `isHidden(item)` is true for the flag or the legacy `archived` stage. `isComplete` ignores the flag. Graduated is already a field (`graduated`), not a stage.

`DEFAULT_STAGE_PHASES` maps the default stages, including `blocked` (waiting) and `cancelled` (closed). `LEGACY_STAGE_PHASES` is the same map plus `archived: "closed"`, because stored data still has the archived stage; F6 migrates it to the flag and deletes this map. Sites that read stored items pass the legacy map.

## Done helper

Two helpers, both taking the workspace's stage-to-phase map:

- **is done**: the stage is in the done phase.
- **is complete**: done phase plus `cancelled`. This gates ship roll-up, graduation and "a container cannot complete".

Signatures in `packages/work/src/phase.ts`: `isDone(stage, phaseOf = DEFAULT_STAGE_PHASES): boolean` and `isComplete(stage, phaseOf = DEFAULT_STAGE_PHASES): boolean`. An unknown stage is false. kb wraps them for stored data as `isDoneStage(stage)` and `isCompleteStage(stage)` (`@wolfpack/kb/client`, backed by `STAGE_PHASES`, an alias of `LEGACY_STAGE_PHASES`). The console calls the work helpers directly with `LEGACY_STAGE_PHASES`. Behaviour changes: the task-notice roll-up now counts live as shipped; cancelled counts as complete (it is not stored yet).

## Consumers

Direct importers of `@wolfpack/work`:

- `packages/protocol/src/work-writes.ts`: `WORK_KINDS`.
- `packages/kb/src/schema/work.ts`: `WORK_KINDS`, `LEGACY_STAGE_PHASES`, `isDone`, `isComplete`.
- `apps/console/src/core/work/stage-phase.ts`: `LEGACY_STAGE_PHASES`, `isComplete`, `isDone`.

Everyone else reaches the helpers through kb (`isDoneStage`, `isCompleteStage`, `STAGE_PHASES`): memory (`work-record.ts`, `work/ship-distill.ts`), hubd (`work-writes.ts`, `activity/derive.ts`), cli (`work-doctor`, `work-backfill`), harness (`wolfd/subagents.ts`, `wolfd/task-notice.ts`) and the console work and graph code.

The engine no longer defines or exports kinds or stages. kb lists the stages it accepts today in one place, `KB_STAGES` in `packages/kb/src/schema/work.ts` (the legacy map minus `blocked` and `cancelled`, which F6 opens).

`packages/memory/src/work-log.ts` (the task log writer) reads no kinds or stages; it uses the Record helpers and the hub's append outcome. It and hubd each define `LOG_FULL = "log_full"`: `packages/memory/src/work-log.ts:39` and `packages/hubd/src/work-writes.ts:81`. Merging the two copies is F7 work.

## Known mismatches with the design

To be written as built. Expected at least:

- `packages/work/src` mentions `archived` once, in `LEGACY_STAGE_PHASES`; F6 deletes it.
- Archived is a stage in the stored data today; the kb schema keeps accepting it (and `STAGE_ORDER`/`COMPLETE_STAGES` still list it) until F6 migrates the data.
- Graduation archives through a stage operation today: `packages/hubd/src/work-approvals.ts:80` (direct path) and `:183` (queued path) apply `{ op: "stage", to: "archived" }`, and the guards at `:109-110`, `:128-131`, `:162-167`, `:220` read `item.stage === "archived"` rather than the flag.
