# Step 5: Kinds and stages

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F6. See [14-plan.md](14-plan.md).

Kind and stage names are free per workspace. Code reads roles and phases, never names.

## 1. Why

Today the names are hardcoded in 15 or more places (vocab, the kb schema, work ops, work writes, bind, threads, tools, console, CLI, subagents, record, ship and activity). There are at least 13 copies of the "done" set (5 of them disagree), the canonical one being `COMPLETE_STAGES` in `kb/src/schema/work.ts`. They disagree on whether archived counts.

Six kinds of workspace were checked, and they all hit the same gaps:
- **Software repo:** an issue can't stand alone.
- **Agency:** the kind names are wrong, there is no invoice kind and no money or date fields, a request can't sit without a parent, and there is no "waiting on client" stage.
- **Dispatch:** runs recur, short-lived items shouldn't need planning, and cancelled can't be told from archived.
- **Fitness:** a session recurs, its flow is planned then done or skipped, and it has no criteria.
- **Research:** the stage names don't fit, and drafts loop through revisions.
- **Household:** chores recur, a plain list needs no parent, and items wait.

## 2. Roles

Each kind has one of four fixed roles:

| Role | Behaviour |
|---|---|
| container | An ongoing area. Never ships. Standing is an optional flag, not part of the role. |
| deliverable | A finite outcome. Owns a thread, auto-ships, graduates, has a plan. |
| unit | Bindable, startable by its assignee, ships. |
| note | A plain note. |

Per-kind flags: `parents` (the allowed parents), `needsCriteria`, `bindable`, `standing`, `template`, `fields` (extra fields such as `amount` and `due`), and `recurring` (reserved, see section 6). None of these exist in code today (`template`, `fields` and `recurring` are not in the work schema); they are new in F6.

`fields` is deferred: the work schema is fixed Zod, and a per-workspace field mechanism needs a schema extension, a Work API path and console rendering that no step owns yet. The agency and fitness examples below depend on it. It is not part of F6 unless the owner adds it.

The `idea` kind has the note role but also sits in the stage list today. A note kind keeps a stage set of its own (open and closed phases only); F6 settles the exact set.

Today there is no transition table: `stageWork` allows any stage to any stage, gated only by `assertAdvanceable` (a container cannot enter a complete stage, and a task needs success criteria past `plan`). The transition table is new in F6. The criteria gate is restated by phase: a kind with `needsCriteria` needs them to enter the ready phase or later.

## 3. Phases

Each stage maps to one phase:

`open` · `ready` · `active` · `waiting` · `done` · `closed`

- **Stage is the outcome.** `cancelled` is a stage in the closed phase. Neither `cancelled` nor `blocked` exists in code today.
- **Flags are visibility.** `graduated` and `archived` are flags on the item, not stages. An archived item is hidden from boards, still searchable, and its history is kept. Today `archived` is a stage (graduation archives through a stage op), so F6 migrates: each archived item gets `archived=true` and its stage from the event log (the last stage before archiving), with `shipped` as the fallback. Today's console hides graduated and archived together (`isGraduated` is true for either); F6 and F17 split them.
- **Waiting** is a real stage (for example `blocked`), in the waiting phase. It is set by hand, and the owner or the assignee moves the item out of it to the stage it came from (the event log has it). The derived dependency chip from step 2 stays beside it and is not replaced.
- The "done" sets collapse into one: the done phase. The complete set that gates ship roll-up, graduation and "a container cannot complete" is the done phase plus `cancelled` (closed phase), so a cancelled child does not block its feature from shipping.
- Phase set check: every stage needs a phase, and the six phases are fixed. Approval for graduate, archive and reassign stays owner-only (today an agent never does these alone, `work-approvals.ts`).

## 4. Shape

**Every kind can stand alone.** No kind requires a parent. A task can sit in the Inbox, and a feature can be standalone. The `parents` flag lists the allowed parents, and "none" is always allowed. The Inbox becomes a view of loose units (parentless units, `partOf` null).

Today the Inbox is a real container item per domain (`ensureInbox`, `INBOX_TITLE`, the `container` field), and parentless tasks, issues and spikes are filed into it. It stays until F7's migration re-parents those items to none; only then does it become a view and the `container` field go. Today an initiative or idea can have no parent and a feature can be standalone only under the current kind rules; the new `parents` flag replaces them in F6.

Today's `claimItem` bypasses the assign gate and the placement rules (it appends the stage change directly). F6 routes it through the gate, which F7 replaces with `PUT /v1/work/:id/hold` (assignee-only start, no `boundBy`).

**Default wolfpack shape:**

```
goal (container, standing optional)
  > initiative (deliverable)
    > feature (deliverable)
      > task (unit)
```

- Other unit kinds: issue, spike. Note kind: idea.
- Deliverables nest at most 2 levels. This is an editable setting. No cycles.
- Each deliverable has its own thread. A thread works on the units directly under it. A unit whose nearest deliverable is an initiative (no feature between) belongs to the initiative's thread.
- Ship and graduation roll up through the nesting on one rule: a deliverable ships when it has at least one child and every child is in the done phase or is cancelled. Today only features auto-ship (`syncFeatureStage`); initiatives never do, so this is new in F6. Graduation keeps its own predicate: an initiative graduates when every child deliverable has graduated. The two predicates differ on purpose, ship on done and graduate on graduated.
- Nesting depth is fixed by kind today and has no setting; the editable depth is new in F6.

Default stages are today's, plus `blocked` (waiting phase) and `cancelled` (closed phase).

**Examples:**
- Agency: client, project, deliverable, invoice `{amount, due}`, request.
- Fitness: programme, block, session. Stages: planned, doing, done, skipped.

## 5. Validation

A workspace must have at least one unit kind, one done phase stage and one closed phase stage. Everything else is free. There is no workspace config today to validate; the check is new in F6.

## 6. Recurrence

Recurrence is a future feature. Keep room for it, and reserve the `recurring` flag. It will probably run on the wolf as a runner, not as a hub schedule. It is not designed now.

## 7. Decisions

Settled by the owner on 2026-11-30:
1. Adopt roles and phases. Names are free per workspace.
2. Four fixed roles: container, deliverable, unit, note.
3. Waiting is a real stage, alongside the derived dependency chip.
4. Cancelled is a stage. Archived and graduated are flags.
5. Recurrence is a future feature. The flag is reserved.
6. Default shape is goal > initiative > feature > task, with deliverables nested at most 2 levels (editable).
7. Every kind can stand alone. The Inbox is a view.
8. Standing is an optional flag, not part of the container role. (Today it exists but is initiative-only; `container` is a separate flag used only by the Inbox.)

## Verified against code

Date: 2026-12-01. Report: `verify/05.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- The transition table is stated as new in F6 (today `stageWork` is any to any). `claimItem` bypasses the assign gate today; F6 routes it through the gate, in `/hold` vocabulary.
- `archived` is a stage in code today. The flag model stands, with a migration: `archived=true`, stage from the event log, `shipped` fallback. The console's graduated/archived conflation is split in F6 and F17.
- Manual `blocked` and the derived dependency chip both stay, with an exit rule. The done-set count is 13 not 7. Complete set, phase-based criteria gate, ship roll-up and the initiative-thread rule are written down.
- The Inbox is a real container today and stays until F7 re-parents items, then becomes a view. `fields` is marked deferred.

Open for the build:
- A `fields` extension mechanism, or dropping the agency and fitness field examples (deferred; F6, F17).
- The exact stage set of a note kind, and `dependencyError` rewrite by role (F6).
- Whether an initiative with only loose units under it ships by the same rule (F6).
- Workspace config for validation lands with F5; the check follows (F6).
