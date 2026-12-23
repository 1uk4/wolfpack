# Work vocabulary

Status: as built after F1a (`work-wolfpack-ILn3G2a`). Later features (F6, F7) update it.

This page describes how work vocabulary is defined in code: kinds, stages, roles, phases, and the one helper that decides whether an item is done. It is the as-built view. The design lives in the restructure docs, which are frozen:


Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md` (none yet).

## Vocabulary

`@wolfpack/work` (`packages/work`) is the single source of the work vocabulary. It has no workspace dependencies and no zod, so the browser console can import it.

Exports (`src/phase.ts`, `src/types.ts`):

- `PHASES` / `Phase`: `open`, `ready`, `active`, `waiting`, `done`, `closed` (fixed).
- `ROLES` / `Role`: `container`, `deliverable`, `unit`, `note` (fixed).
- `WORK_KINDS` / `WorkKind`: `idea`, `initiative`, `feature`, `task`, `issue`, `spike`, with `DEFAULT_KIND_ROLES` (idea note, initiative container, feature deliverable, task/issue/spike unit).
- `STAGES` / `Stage`: `idea`, `plan`, `feasibility`, `approved`, `in_build`, `blocked`, `shipped`, `live`, `cancelled`. No `archived`.
- `DEFAULT_STAGE_PHASES`, `LEGACY_STAGE_PHASES`, `StagePhases`, `isDone`, `isComplete` (below).
- `WorkItem`, `WorkEvent`: plain structural interfaces (stage and kind are strings).

The two old kinds lists (`protocol/src/work-writes.ts` and `engine/src/config/vocab.ts`) are gone: protocol and kb build their `z.enum` from `WORK_KINDS`. The engine keeps only knowledge vocabulary (entry kinds, relation kinds, facet keys).

## Phases

Each stage maps to one of six fixed phases: `open`, `ready`, `active`, `waiting`, `done`, `closed`. Code reads roles and phases, never stage names.

Archived is a flag, not a stage: `Stage` in `@wolfpack/work` has no `archived` member, and `WorkItem.archived?: boolean` (absent = not archived) hides an item from boards without completing it. The kb item schema has the same optional `archived` field, and kb's `isHidden(item)` is true for the flag or the legacy `archived` stage. `isComplete` ignores the flag. Graduated is already a field (`graduated`), not a stage.

`DEFAULT_STAGE_PHASES` maps the default stages, including `blocked` (waiting) and `cancelled` (closed). `LEGACY_STAGE_PHASES` is the same map plus `archived: "closed"`, because stored data still has the archived stage; F6 migrates it to the flag and deletes this map. Sites that read stored items pass the legacy map.

## Done helper

Two helpers, both taking the workspace's stage-to-phase map:

- **is done**: the stage is in the done phase.
- **is complete**: done or closed phase (by default `cancelled`). This gates ship roll-up, graduation and "a container cannot complete".

Signatures in `packages/work/src/phase.ts`: `isDone(stage, phaseOf = DEFAULT_STAGE_PHASES): boolean` and `isComplete(stage, phaseOf = DEFAULT_STAGE_PHASES): boolean`. An unknown stage is false. kb wraps them for stored data as `isDoneStage(stage)` and `isCompleteStage(stage)` (since removed; call the `packages/work` helpers with `LEGACY_STAGE_PHASES`). The console calls the work helpers directly with `LEGACY_STAGE_PHASES`. Behaviour changes: the task-notice roll-up now counts live as shipped; cancelled counts as complete (it is not stored yet).

## Consumers

Direct importers of `@wolfpack/work`:

- `packages/protocol/src/schema/work/work-writes.ts`: `WORK_KINDS`.
- `packages/kb-core/src/work.ts`: `WORK_KINDS`, `LEGACY_STAGE_PHASES`, `isDone`, `isComplete`.
- The console: `apps/console/src/systems/graph/model/stage-phase.ts`, `graduate.ts` and `roles.ts`, `apps/console/src/systems/work/model/`, `apps/console/src/systems/thread/model/feature-progress.ts` and `apps/console/src/shared/work/roles.ts` (`DEFAULT_STAGE_PHASES`, `DEFAULT_WORKSPACE_SHAPE`, `isComplete`, `isDone`, `phaseOfStage`, `roleOfKind`).

Everyone else reaches the helpers through kb (`isDoneStage`, `isCompleteStage`, `STAGE_PHASES`): memory (`work-record.ts`, `work/ship-distill.ts`), hubd (`work-writes.ts`, `activity/derive.ts`), cli (`work-doctor`, `work-backfill`), harness (`wolfd/subagents.ts`, `wolfd/threads/task-notice.ts`) and the console work and graph code.

The engine no longer defines or exports kinds or stages. kb lists the stages it accepts today in one place, `KB_STAGES` in `packages/kb-core/src/work.ts` (the legacy map minus `blocked` and `cancelled`, which F6 opens).

`packages/memory/src/work-log/work-log.ts` (the task log writer) reads no kinds or stages; it uses the Record helpers and the hub's append outcome. It and hubd each define `LOG_FULL = "log_full"`: `packages/memory/src/work-log/work-log.ts:39` and `packages/hubd/src/services/work/work-writes.ts:81`. Merging the two copies is F7 work.

## Known mismatches with the design

- `packages/work/src` mentions `archived` once, in `LEGACY_STAGE_PHASES`; F6 deletes it.
- Archived is a stage in the stored data today; the kb schema keeps accepting it (`KB_STAGES`, `STAGE_ORDER`) until F6 migrates the data. kb does not yet accept `blocked` or `cancelled`.
- `KB_STAGES` is a second stage list beside `STAGES`, because kb must accept exactly today's stored set until F6.
- `WorkItem` and `WorkEvent` exist twice: kb's zod schemas (with kb's branded ids) are the validating source, and `@wolfpack/work` has plain interfaces. Moving the schemas would pull kb types into `@wolfpack/work`; F7 settles one definition.
- Kind roles (`DEFAULT_KIND_ROLES`) are exported but not yet read: `BINDABLE_KINDS` in kb is still a kind list. F6 replaces kind checks with role checks.
- Graduation archives through a stage operation today: `sendAndArchive` (the shared graduate action) and `approve` (the queued path) in `packages/hubd/src/services/work/work-approvals.ts` apply `{ op: "stage", to: "archived" }`, and the guards in `create` (including its direct path), `approve` and `archiveOrder` read `item.stage === "archived"` rather than the flag.

## Events

The hub emits typed v1 work.* and request.* events (payloads: decision 0069, packages/protocol/src/v1/events.ts). A local work copy (F12) can subscribe instead of polling; work.created and work.updated carry the item revision.

## Design decisions

Settled by the owner during the restructure design; they hold unless a decision record above says otherwise.

### Work item

1. Intended wolf (assignee) and live wolf (from focus) are separate. Holder and boundBy are dropped.
2. One Record replaces log and note. Old notes are migrated.
3. The Inbox is a workspace setting. `partOf` null means Inbox. container is dropped.
   Kinds and stages come from roles and phases. Graduated and archived are flags. No kind needs a parent (step 5).
4. Mixed content and field batch edits are allowed.
5. Gates for assign, archive and graduate are owner-only.
6. Record caps are editable workspace settings with a per-kind override. Today's numbers are only defaults.

Code that deletes with this step: `@wolfpack/work-server` and `packages/agent` go in F18, after the extension test fixture moves (owner decision; `06-contract.md` §7).
