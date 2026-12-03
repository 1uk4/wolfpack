# 0028. Stage rules driven by the workspace shape; claim becomes start

Status: accepted (work-wolfpack-K3SagS4 F6-8, F6-9, F6-10, feature F6). Frozen docs: 05-kinds-and-stages.md.

## Context

Stage gates, placement, roll-up, graduation readiness and claim each carried their own kind and stage names (`feature`, `task`, `in_build`, `archived`, `CLAIMABLE_STAGES`, `BEFORE_BUILD`, `GRADUATABLE_KINDS`). A workspace with renamed kinds or stages behaved differently from the default one.

## Decision

1. One pure module, `@wolfpack/work` `rules.ts`, answers every rule from a `WorkspaceShape`: `transitionError`, `placementError`, `dependencyError`, `shipDecision`, `followsIntoActive`, `canGraduate`, `readyToGraduate`, `startPlan`. The kb schema, kb work-ops, memory stage-sync and graduate, the console core and hubd delegate to it. Kinds are read through roles (container, deliverable, unit) and stages through phases.
2. Transitions outside the shape's table are refused. A `needsCriteria` kind cannot enter the ready phase or later without criteria. A container cannot reach a done or closed phase. `waiting` is manual: it exits only to the stage it came from (read from the ledger), and only by the owner or the assignee (no holder: the owner; a holder: a non-owner actor). The derived dependency chip still shows.
3. Ship rule: a deliverable ships when it has at least one child and every child is in a done phase or cancelled. It climbs through parents, so two deliverable levels roll up. An initiative graduates when every child deliverable graduated. An initiative with only loose units follows the same rule and counts them as children (owner default).
4. Dependencies: both items must share the nearest deliverable.
5. Claim is now start (`startPlan`): only a unit, placed where the rules allow, in the ready or active phase, with criteria. The hub moves it to the active stage. It appends no `work.bound` and checks no hold or inheritance. Another wolf's item goes through the `reassign` gate: `owner` refuses with 403, `none` assigns it to the starter. The old bypass is removed (feature claims, direct approved to in_build staging, placement skipped).

## Deviations from the frozen docs

- `KB_WORKSPACE` is the default shape plus a legacy closed stage `archived`, exempt from the container and criteria gates. Graduation still archives through the stage op until F6-11 turns archived into a flag.
- Loose units directly under an initiative are allowed (placement uses the shape's parent list).
- KB stages gained `blocked` and `cancelled` (note kind `idea` stage, closed `cancelled`).
- hubd guard messages changed (new entries for stage outside the table, stage not allowed for the kind, waiting exit and its actor).
- Console tests: issues and spikes are assignable and movable like tasks, because the unit role decides.

## Deferred

- F7: `PUT /v1/work/:id/hold` replaces claim; unclaim then goes. `unclaim` stays only to clear legacy `work.bound` events.
- F6-11: migrate archived and stage values to the shape; then drop the legacy stage.
- Hub-served shapes per workspace: the console and kb still read the default shape.
- `task_bind` on a feature in `extensions/wolfpack-memory/unified-tasks.ts` still calls the hub claim, which now refuses a feature; the extension needs a follow-up in F7.
- Literal kind names left outside the listed paths: hubd feature-assign cascade (`c.kind === "task"` in `applyOpsUnchecked`), `kb-graph-model.ts` `stageLabel`.
