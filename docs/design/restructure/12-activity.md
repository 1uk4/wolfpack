# Step 12: Activity

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F11 (with F4 for the outbox). See [14-plan.md](14-plan.md).

See 13-console.md § Hub-optional: the machine outbox here is the same durable outbox.

Activity is the history companion to the live graph (step 11): what happened to work, the KB and Memory, over time. It holds no content and no dollars.

## 1. Today

- **The bus is in memory only** (`hubd/src/activity/bus.ts`). Presence keeps the last event per actor, for 1 hour at most.
- **`derive.ts`** turns work and KB writes into activity events. It is lossy: the queue holds 2000 and drops the newest.
- **Permanent histories:**
  - the work ledger, `ledger/work-events.jsonl` (`kb/src/schema/work.ts`, around lines 124 to 175; typed and attributed);
  - the KB ledger (`hubd/src/kb-activity.ts`), the single append-only source of truth. Its events (`kb/src/shared/schemas/events.ts`, read to about line 120): contribution, decision (create, merge, unchanged, reject, parked, unclassified, with candidates and scores), routed, entry_written (create, merge, supersede), entry_retired (reason, survivors) and rejected. So the curator's decisions are already permanent. The vocabulary is larger than that list: aliased, clustered, crystallized, subscribed, fed (legacy), section_created, section_split, section_removed, entry_placed, sections_replaced and section_crystallized. The section tree history is already permanent too. Only curate-start and curate-done are missing;
  - the usage ledger, per machine.
- **The KB ledger is den-local** (`ledger/events.jsonl`, marked "never synced" in `kb/src/librarian/ledger.ts`). "KB history" therefore means the curator hub's ledger. A wolf's own contribution history comes from its machine outbox.
- **Ingest** (`hubd/src/activity/ingest.ts`) is a throttle only: 20 events a second, burst 100. Stats are in memory.
- **The Record** (`memory/src/work-record.ts`) is a `## Record` section in the item doc body, capped at 4000 characters, keyed by feature id and rewritten whole. It is not a history.
- **Routes:** `GET /v1/kb/activity`, and the console's KB activity page, per KB domain.
- **Memory receipts** join to the KB `decision` event by (from, denTopicId, hash).
- **Console memory pulses** (`observation_captured`, `record_written`, `topic_archived`, `sweep_item`, in `graph-activity.ts`) are live only.
- **Lost today:** thread, subagent, memory, curator and owner events are never persisted.

## 2. Proposal

**Read model over three sources,** merged by (ts, id):
1. the work ledger;
2. the KB ledger;
3. a new hub file, `ledger/activity.jsonl`, that holds only what no ledger records.

**Persisted in the new file** (state changes only):
- memory stages;
- thread and agent state: started, finished, needs-you, answered;
- curator start and done;
- handoff and review;
- owner events.

Not persisted: active/idle flips, and KB reads.

**Record shape**

```yaml
ActivityRecord:
  id:
  ts:
  kind:
  actor: {wolf, machine, thread, subagent, owner}
  target: {kind, id, domain, workspace, title}
  ref:        # optional, points to the source record
  n:          # optional count
```

No content. `ref` points to the source. The Record is pointed to through `ref`, never copied.

**Memory rows stamp the observation's work and feature ids,** so the feature filter needs no work lookup for memory rows.

**Machines** keep a durable outbox and POST batches. The hub dedupes by id. Nothing is lost while the hub is down.

**Retention.** Never deleted. Monthly files, like the usage ledger. The size shows in Pack health. Archive is manual only.

**Visibility.** The owner sees everything. A wolf sees only the workspaces it works in, like `/v1/kb/graph`.

**Filters:** workspace, feature (resolved at read time), item, wolf, machine, thread, kind, KB domain, since and until, cursor. Machine and workspace are stamped from the same place as Usage.

**Routes and CLI**
- `GET /v1/activity/history`. `/v1/kb/activity` reuses the same reader.
- `POST /v1/activity` appends persisted kinds first, then publishes (write, then fan out), so a crash cannot lose an event that was already shown live. Drops are counted in the stats. (Ingest stays a throttle; the append is added to the route.)
- `wolfpack activity [...] [--follow]`.

**Graph link.** Clicking a graph node opens its history, keyed by the same node ids.

**Usage.** Joined on read. No dollars in activity rows.

**All-local.** The same reader over local files.

## 3. Decisions

Settled by the owner on 2026-11-30:
1. Persist only what no ledger covers, and read it together with the work and KB ledgers.
2. State changes only. No active/idle flips and no KB reads.
3. The owner sees everything. A wolf sees only the workspaces it works in.
4. Keep forever, in monthly files. Show the size in Pack health. Archive is manual.
5. Graph is live; Activity is history.

## 4. Unread

Check these at build time:
- where the memory frames are defined;
- the console activity page (body and real path);
- the equivalent of `changes.jsonl` (not found; maybe the hub's revisions).
