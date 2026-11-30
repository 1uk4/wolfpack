# Step 2: Work item

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F1, F4, F7, F14. See [14-plan.md](14-plan.md).

See 13-console.md § Hub-optional: a per-item revision and a local work copy.

One work item is one unit of work: initiative, feature, task, issue, spike or idea. This step fixes its schema, its hierarchy, its Record, who works on it, and how it maps to tools, routes and the CLI.

## 1. Schema

**Keep:** id, title, kind, stage, area, partOf, assignee, successCriteria, standing, dependsOn, graduated, body, summary (up to 140 characters).
- kind and stage are checked against the workspace config. Their names are free per workspace; code reads each kind's role and each stage's phase, never the names (`05-kinds-and-stages.md`).
- graduated and archived are flags on the item, not stages. Cancelled is a stage.
- No kind needs a parent. `partOf` is optional for every kind.
- body is returned only by `GET /v1/work/:id`, never in lists.

**Rename:** domain becomes workspace.

**Group:** scheduledFor and durationMinutes become `schedule {at, minutes}`. `at` is ISO with a timezone (today it has none).

**Drop:**
- container (the Inbox is a workspace setting, see section 4).
- log (the Record replaces it).
- nodeType (it is always "work").
- shipped (derive it from the last move into shipped).
- blocks (derive it from dependsOn).
- boundBy and holder (see section 5).

**Add or fix:**
- created and updated become full timestamps (day-only today).
- updated also bumps on content writes (body and section edits).
- area gets a PATCH op (it has an event but no op today).
- The ID regex forbids hyphens in the workspace name, but the registry allows them. Fix this in workspace naming.

**IDs** stay `work-<workspace>-<7 chars>`.

## 2. Hierarchy

The rules live in `workspace.yaml`, not in code:
- kinds: each with a role (container, deliverable, unit, note) and the allowed parents (none is always allowed)
- stages: their order and the phase each maps to (open, ready, active, waiting, done, closed)
- gates (who may assign, archive, graduate)
- Record caps
- the inbox setting
- auto-ship

Today's hardcoded checks (`placementError`, `assertAdvanceable`) read this config instead.

Auto-ship stays: a feature ships when all its children are done, and reopens if a child reopens.

## 3. The Record

One Record replaces both logs: the ledger event written by `task_note` and the `## Record` lines in the body. It is an event stream, rendered into the body on demand.

Line shape: `{at, src, kind, text, ids}`
- kind is decision, change, finding or problem.

**Caps are settings, not constants.** They live in `workspace.yaml`:

```yaml
record: {lineMax: 240, linesPerCall: 20, totalMax: 6000}   # defaults
  # per-kind override, for example:
  # kinds: {feature: {totalMax: 4000}}
```

- lineMax: characters in one line.
- linesPerCall: lines in one call.
- totalMax: characters in the whole Record.
- A per-kind override is allowed. The shipped defaults are 240, 20 and 6000 for a task, and 4000 total for a feature. They are only defaults.

Rules:
- A line whose ids are already present is skipped.
- The Record closes when the item is archived.
- `task_note` becomes a Record line of kind change.
- Old notes are migrated into the Record.

## 4. Inbox and links

**Inbox.** The Inbox is a workspace setting, not a fake item (`ensureInbox` goes away). An item with `partOf` null is in the Inbox. The "loose item for self" rule moves out of `work-proxy.ts` into the workspace config.

**Work links** are only `depends_on` and `blocks`.
- `blocks` is the inverse of `depends_on`; it is derived, not stored.
- No links across scopes that break the rules, and no cycles.

**Graph edges, not work links:** part_of, refines, references, graduated_from.

`GET /v1/work/:id/links` returns both directions.

## 5. Intended wolf and live wolf

Two ideas, kept apart:

- **Intended wolf** = the assignee. It is stored on the item and changed only through the gates.
- **Live wolf** = the wolf whose thread is focused on the item right now. It is derived from thread focus (presence), and never stored on the item.

Consequences:
- The holder and `boundBy` are dropped. Nothing is folded into a third field.
- **Start is assignee-only.** It moves approved to in_build. Anyone else files a request. Today's claim silently assigns the claimant and bypasses the reassign gate; that ends.
- **Focus (bind)** is thread state. It is not stored on the item and not a file. It is the source of the live wolf.
- Binding to someone else's item is read-only. Appending to its Record needs the assignee.
- The hub refuses writes from a non-assignee per the gates.
- The old inheritance check is redundant: assigning an item cascades to its children.

Migration: ignore old `work.bound` and `work.unbound` events and drop the field. `boundBy` is polluted: a bind from outside the hub can displace a claim today (last writer wins). It only gated claim, unclaim, retire and wolf deletion, so dropping it is safe.

## 6. Mixed batch edits

One batch may mix content ops (body, sections, Record) and field ops (stage, assignee, schedule, links). Today `recordAppend` cannot be mixed with ledger ops. The batch applies in one short write and is not copied to a scratch directory.

## 7. Tools, routes and CLI

| Tool | Route | CLI |
|---|---|---|
| task_query | GET /v1/work, GET /v1/work/:id | ls, show |
| task_bind, task_unbind, task_query (current) | GET, PUT, DELETE /v1/threads/:id/focus | focus |
| task_claim, task_release | PUT, DELETE /v1/work/:id/hold | start, release |
| task_create | POST /v1/work (one item or an array, keeps `$0`) | new |
| task_note | POST /v1/work/:id/record | record |
| task_update, task_stage, task_move, task_schedule, task_link | PATCH /v1/work/:id | set |
| task_done | PATCH stage to shipped, plus a card on the client | done |
| task_graduate | POST /v1/work/:id/graduation (files a request per the gates) | graduate |

Notes:
- "Default to the bound item" moves to the client's Focus lookup.
- The ids multi-card is console UX.
- Under the new model `hold` is the assignee-only "start" and release. It no longer sets an assignee or holder.
- **Route names are final** (`06-contract.md`): `/hold`, `/graduation` and `/record`. `/holder` and `/graduate` are dropped, and `01-workspace.md` now matches.

## 8. Broken today

- WORK_KINDS is defined twice. The protocol schema is loose and the kb one is strict.
- LOG_FULL is documented as 409 but throws invalid_request.
- Body and section writes do not bump `updated` or emit an event.
- A batch PATCH copies the whole ledger and the work directory to a scratch dir. This is costly on a 1 CPU host.
- `mapWorkError` matches error messages by regex.
- `recordAppend` cannot be mixed with ledger ops.
- Claim and assign both set the assignee. The assign gate is enforced in three places.
- The loose-item-for-self rule lives in `work-proxy.ts`.
- The Inbox is a fake item.
- Three state loaders: merged .md and ledger, cached ledger-only, and `loadWorkState` for writes. Reads use the cached state and writes the loaded one. The .md frontmatter is a second source of truth.
- `etagOfItem` hashes the body only. It may miss stage changes (unverified).
- Idempotency keys expire after 7 days and are not exported.

## 9. Decisions

Settled by the owner on 2026-11-30:
1. Intended wolf (assignee) and live wolf (from focus) are separate. Holder and boundBy are dropped.
2. One Record replaces log and note. Old notes are migrated.
3. The Inbox is a workspace setting. `partOf` null means Inbox. container is dropped.
   Kinds and stages come from roles and phases. Graduated and archived are flags. No kind needs a parent (step 5).
4. Mixed content and field batch edits are allowed.
5. Gates for assign, archive and graduate are owner-only.
6. Record caps are editable workspace settings with a per-kind override. Today's numbers are only defaults.

Not read yet: `kb/schema/work.ts` in full, `protocol/work-writes.ts`, and the work reads, state, approvals and idempotency code. Verify them before building the contract.
