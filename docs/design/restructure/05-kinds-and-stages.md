# Step 5: Kinds and stages

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F6. See [14-plan.md](14-plan.md).

Kind and stage names are free per workspace. Code reads roles and phases, never names.

## 1. Why

Today the names are hardcoded in 15 or more places (vocab, the kb schema, work ops, work writes, bind, threads, tools, console, CLI, subagents, record, ship and activity). There are at least 7 copies of the "done" set, and they disagree on whether archived counts.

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

Per-kind flags: `parents` (the allowed parents), `needsCriteria`, `bindable`, `standing`, `template`, `fields` (extra fields such as `amount` and `due`), and `recurring` (reserved, see section 6).

## 3. Phases

Each stage maps to one phase:

`open` · `ready` · `active` · `waiting` · `done` · `closed`

- **Stage is the outcome.** `cancelled` is a stage in the closed phase.
- **Flags are visibility.** `graduated` and `archived` are flags on the item, not stages. An archived item is hidden from boards, still searchable, and its history is kept.
- **Waiting** is a real stage (for example `blocked`), in the waiting phase. The derived dependency chip from step 2 stays beside it.
- The 7 "done" sets collapse into one: the done phase.

## 4. Shape

**Every kind can stand alone.** No kind requires a parent. A task can sit in the Inbox, and a feature can be standalone. The `parents` flag lists the allowed parents, and "none" is always allowed. The Inbox is only a view of loose units.

**Default wolfpack shape:**

```
goal (container, standing optional)
  > initiative (deliverable)
    > feature (deliverable)
      > task (unit)
```

- Other unit kinds: issue, spike. Note kind: idea.
- Deliverables nest at most 2 levels. This is an editable setting. No cycles.
- Each deliverable has its own thread. A thread works on the units directly under it.
- Ship and graduation roll up through the nesting.

Default stages are today's, plus `blocked` (waiting phase) and `cancelled` (closed phase).

**Examples:**
- Agency: client, project, deliverable, invoice `{amount, due}`, request.
- Fitness: programme, block, session. Stages: planned, doing, done, skipped.

## 5. Validation

A workspace must have at least one unit kind, one done phase stage and one closed phase stage. Everything else is free.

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
8. Standing is an optional flag, not part of the container role.
