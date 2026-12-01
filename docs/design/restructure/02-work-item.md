# Step 2: Work item

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F1a, F4, F7, F14. See [14-plan.md](14-plan.md).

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
- Each item carries a `revision` (a counter bumped on every write, content and field alike, Record appends included). It is the `If-Match` value (`06-contract.md` §1). Today's ETag hashes the body only. New in F4/F7.
- The `.md` frontmatter stays as a derived, read-only copy of the Record and ledger (owner decision). The ledger is the only source of truth.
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
- Old notes are migrated into the Record. The fold ignores the old `task_note` events, and the next ledger compaction rewrites them as Record lines (owner decision).
- The dedupe key for "ids already present" is the item's own Record: a line is skipped only when all its ids are already present in that Record (checked in F7).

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
- **Start is assignee-only.** It moves the item from a ready-phase stage to an active-phase stage (today approved to in_build; code reads phases, not names). Anyone else files a request. Today's claim silently assigns the claimant and bypasses the reassign gate; that ends.
- **Focus (bind)** is thread state. It is not stored on the item and not a file. It is the source of the live wolf.
- Binding to someone else's item is read-only. Appending to its Record needs the assignee.
- The hub refuses writes from a non-assignee per the gates.
- The old inheritance check is redundant: assigning an item cascades to its children.

Migration: the fold ignores old `work.bound` and `work.unbound` events and drops the field; the next compaction rewrites the ledger without them (owner decision). Import (`work-import.ts`) keeps reading them until then. `boundBy` is polluted: a bind from outside the hub can displace a claim today (last writer wins). It only gated claim, unclaim, retire and wolf deletion, so dropping it is safe.

## 6. Mixed batch edits

One batch may mix content ops (body, sections, Record) and field ops (stage, assignee, schedule, links). Today `recordAppend` cannot be mixed with ledger ops. The batch applies in one short write and is not copied to a scratch directory. Today the scratch copy gives a batch of two or more ops its all-or-nothing behaviour (`applyOps`); F7 must replace it with an atomic ledger append of the whole batch, validated first.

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

- WORK_KINDS is defined twice. The protocol copy (`protocol/src/work-writes.ts`) is a loose array on return and strict only on the create body; the strict `z.enum` copy is in `engine/src/config/vocab.ts` (kb imports it). F1a deletes both.
- LOG_FULL throws `invalid_request` with `code: LOG_FULL` inside hubd. The proxy already maps it to 409, so only the internal error class is wrong. A second `LOG_FULL` lives in `memory/src/work-log.ts`.
- The done-stage set is hardcoded in at least 13 places, and five of them disagree (some omit `live` or `archived`). F1a adds one phase-based "is done" helper that all adopt.
- Body and section writes do not bump `updated` or emit an event.
- A batch PATCH of two or more ops (or one cascading assign) copies the whole ledger file and one workspace's `work/` directory to a scratch dir. This is costly on a 1 CPU host. Content-only batches and single ops skip the copy.
- `mapWorkError` matches error messages by regex.
- `recordAppend` cannot be mixed with ledger ops.
- Claim and assign both set the assignee. The assign gate is enforced in two places (`work-proxy.ts`), and claim bypasses it (`claimItem`).
- The loose-item-for-self rule lives in `work-proxy.ts`.
- The Inbox is a fake item.
- Two state loaders: `loadMergedWorkState` (hubd, merges `.md` and ledger, used by reads) and `loadWorkState` (kb, ledger only, used by writes). The .md frontmatter is a second source of truth; it becomes a derived read-only copy (section 1).
- `etagOfItem` hashes the body only, so a stage-only change does not alter it (verified).
- Idempotency keys expire after 7 days (a fixed constant) and are not exported.

## 9. Decisions

Settled by the owner on 2026-11-30:
1. Intended wolf (assignee) and live wolf (from focus) are separate. Holder and boundBy are dropped.
2. One Record replaces log and note. Old notes are migrated.
3. The Inbox is a workspace setting. `partOf` null means Inbox. container is dropped.
   Kinds and stages come from roles and phases. Graduated and archived are flags. No kind needs a parent (step 5).
4. Mixed content and field batch edits are allowed.
5. Gates for assign, archive and graduate are owner-only.
6. Record caps are editable workspace settings with a per-kind override. Today's numbers are only defaults.

Code that deletes with this step: `@wolfpack/work-server` and `packages/agent` go in F18, after the extension test fixture moves (owner decision; `06-contract.md` §7).

## Verified against code

Date: 2026-12-01. Report: `verify/02.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- §8 corrected: strict kinds copy is in `engine/src/config/vocab.ts`; LOG_FULL is 409 at the proxy; two state loaders, not three; the assign gate is in two places; `etagOfItem` gap verified; batch scratch copy is conditional.
- Added the per-item `revision` (the `If-Match` value) and the derived read-only frontmatter copy.
- Old `work.bound`/`work.unbound`/note events: ignored by the fold, rewritten at the next compaction.
- Start is phrased by phase, not stage names; the claim-bypasses-the-gate behaviour change is called out.
- `work-server` and `packages/agent` deletion pinned to F18; done-stage helper added to F1a.
- Builds-in lines updated to split features.

Open for the build:
- What gives a mixed batch of two or more ops its all-or-nothing behaviour once the scratch copy goes (F7).
- Whether a person (the owner) can be an assignee, for "retire a wolf reassigns to the owner" in 03 (F5, F7).
- Whether a cancelled item's Record stays open, and the inbox rule for top-level initiatives (F7, F6).
- Exact `task_*` schemas and `scheduledFor` callers, not traced (F14, F7).
