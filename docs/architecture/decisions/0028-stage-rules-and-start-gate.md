# 0028. Stage rules driven by the workspace shape; claim becomes start

Status: accepted (work-wolfpack-K3SagS4 F6-8, F6-9, F6-10, F6-11, feature F6). Frozen docs: 05-kinds-and-stages.md.

## Context

Stage gates, placement, roll-up, graduation readiness and claim each carried their own kind and stage names (`feature`, `task`, `in_build`, `archived`, `CLAIMABLE_STAGES`, `BEFORE_BUILD`, `GRADUATABLE_KINDS`). A workspace with renamed kinds or stages behaved differently from the default one.

## Decision

1. One pure module, `@wolfpack/work` `rules.ts`, answers every rule from a `WorkspaceShape`: `transitionError`, `placementError`, `dependencyError`, `shipDecision`, `followsIntoActive`, `canGraduate`, `readyToGraduate`, `startPlan`. The kb schema, kb work-ops, memory stage-sync and graduate, the console core and hubd delegate to it. Kinds are read through roles (container, deliverable, unit) and stages through phases.
2. Transitions outside the shape's table are refused. A `needsCriteria` kind cannot enter the ready phase or later without criteria. A container cannot reach a done or closed phase. `waiting` is manual: it exits only to the stage it came from (read from the ledger), and only by the owner or the assignee (no holder: the owner; a holder: a non-owner actor). The derived dependency chip still shows.
3. Ship rule: a deliverable ships when it has at least one child and every child is in a done phase or cancelled. It climbs through parents, so two deliverable levels roll up. An initiative graduates when every child deliverable graduated. An initiative with only loose units follows the same rule and counts them as children (owner default).
4. Dependencies: both items must share the nearest deliverable.
5. Claim is now start (`startPlan`): only a unit, placed where the rules allow, in the ready or active phase, with criteria. The hub moves it to the active stage. It appends no `work.bound` and checks no hold or inheritance. Another wolf's item goes through the `reassign` gate: `owner` refuses with 403, `none` assigns it to the starter. The old bypass is removed (feature claims, direct approved to in_build staging, placement skipped).

## Deviations from the frozen docs

- (Superseded by F6-11 below.) `KB_WORKSPACE` was the default shape plus a legacy closed stage `archived`.
- Loose units directly under an initiative are allowed (placement uses the shape's parent list).
- KB stages gained `blocked` and `cancelled` (note kind `idea` stage, closed `cancelled`).
- hubd guard messages changed (new entries for stage outside the table, stage not allowed for the kind, waiting exit and its actor).
- Console tests: issues and spikes are assignable and movable like tasks, because the unit role decides.

## Deferred

- F7: `PUT /v1/work/:id/hold` replaces claim; unclaim then goes. `unclaim` stays only to clear legacy `work.bound` events.
- Hub-served shapes per workspace: the console and kb still read the default shape.
- `task_bind` on a feature in `extensions/wolfpack-memory/unified-tasks.ts` still calls the hub claim, which now refuses a feature; the extension needs a follow-up in F7.
- Literal kind names left outside the listed paths: hubd feature-assign cascade (`c.kind === "task"` in `applyOpsUnchecked`), `kb-graph-model.ts` `stageLabel`.

## F6-11: archived is a flag, not a stage

- **Model.** `WorkItem.archived` (true only) replaces the `archived` stage. A new event `work.archived` sets it. An archived item keeps the stage it had (a graduated feature stays `shipped`). `KB_WORKSPACE` is now the default shape; `LEGACY_STAGE_PHASES`, `LEGACY_ARCHIVE_STAGES` and the gate exemptions are deleted. Archived items refuse stage moves, graduation and new children; a child that is archived counts as complete for roll-up (as before).
- **Graduation** sets the flag (hubd op `archive`) instead of moving the stage. The wire call is unchanged: `PATCH { stage: "archived" }` maps to the archive op, because the `/v1/work` routes belong to F7.
- **Reading old data.** The ledger schema still accepts `archived` in `work.created.stage` and `work.staged.to` and folds it to the flag (stage = the last stage before archiving, else `shipped`). Item files with `stage: archived` read the same way.
- **Migration** (note 2026-12: `hubd work-migrate-archived` was removed in #200, work-wolfpack-B5jB0kf; historical). `hubd work-migrate-archived --data-dir <dir> [--dry-run]`: owner-run with the hub stopped (takes the writer lock), backs the ledger up to `<dataDir>/backups/work-migrate-archived-<stamp>/`, rewrites the legacy lines to `work.archived` atomically and re-renders the items. Idempotent. Not run at startup.
- **Legacy un-archive moves.** A legacy ledger can move an item out of `archived` (a `work.staged` from `archived` to another stage). The migration maps every `work.staged` to `archived` to `work.archived` and keeps the later lines as they are; the fold sets the flag once and a later stage move on an archived item is refused, so such an item ends up `archived=true` with its last stage taken from the log. No legacy un-archive survives as an un-archive. Review this list with `--dry-run` before running.
- **Crash repair.** The ledger is replaced before the item files are re-rendered. A rerun on a clean ledger re-renders any archived item whose file lacks the flag and reports it as migrated; no backup is taken for that.
- **Deploy order** (historical, see the migration note above). Hub, migration and console go out together: stop hubd, run `work-migrate-archived`, start the new hubd, then update the console. An OLD console against a migrated hub shows archived items on its boards, because it hides them by the `archived` stage name and the migrated items now carry their last stage. An old hub with a migrated ledger is not supported either way (the fold is new). Do not migrate ahead of the hub and console release.
- **Console** tells graduated (has a graduation date) from archived (flag): both hide behind the Graduated toggle and grey out; `TableRow.archived` and `graduated` are separate fields.
