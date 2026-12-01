# Step 12: Activity

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F11 (with F4 for the outbox, F7 for thread lifecycle emitters and F12 for the wolf-side transport). See [14-plan.md](14-plan.md).

The machine outbox used here is the one widened workerd-owned queue described in 13-console.md § Hub-optional. Step 13 owns the description; this step only adds the activity item type.

Activity is the history companion to the live graph (step 11): what happened to work, the KB and Memory, over time. It holds no content and no dollars.

## 1. Today

- **The bus is in memory only** (`hubd/src/activity/bus.ts`). Presence keeps one slot per actor and state-bearing verb group, expiring on the hub clock (the TTL maximum is 1 hour; hub-derived events 30 seconds; 5000 entries).
- **`derive.ts`** turns work and KB writes into activity events. It is lossy: the queue holds 2000 and drops the newest.
- **Permanent histories:**
  - the work ledger, `ledger/work-events.jsonl` (`kb/src/schema/work.ts`, around lines 124 to 175; typed and attributed);
  - the KB ledger, `ledger/events.jsonl`, the single append-only source of truth (`hubd/src/kb-activity.ts` only reads and indexes it). Its events (`kb/src/shared/schemas/events.ts`, read to about line 120): contribution, decision (create, merge, unchanged, reject, parked, unclassified, with candidates and scores), routed, entry_written (create, merge, supersede), entry_retired (reason, survivors) and rejected. So the curator's decisions are already permanent. The vocabulary is larger than that list: aliased, clustered, crystallized, subscribed, fed (legacy), section_created, section_split, section_removed, entry_placed, sections_replaced and section_crystallized. The section tree history is already permanent too. Only curate-start and curate-done are missing from the ledger. They exist today as live bus verbs (emitted by `derive.ts` for the hub actor "curator") but are not persisted; this step persists them in `activity.jsonl` (settled by the owner);
  - the usage ledger, per machine.
- **The KB ledger is den-local** (`ledger/events.jsonl`, marked "never synced" in `kb/src/librarian/ledger.ts`). "KB history" therefore means the curator hub's ledger. A wolf's own contribution history comes from its machine outbox.
- **Ingest** (`hubd/src/activity/ingest.ts`) validates, spoof-checks (`wolfOnHost`), sets presence and publishes. It is **synchronous** and throttles at 20 events a second, burst 100, with a 64 KB body cap and a batch maximum of 100. Event ids are random UUIDs and there is no dedupe. Stats are in memory. "Append first, then publish" is therefore a rework of the route (new in F11).
- **The Record** (`memory/src/work-record.ts`) is a `## Record` section in the item doc body, capped at 4000 characters, keyed by feature id and rewritten whole. It is not a history.
- **Routes:** `GET /v1/kb/activity`, per KB domain. There is no console KB activity page today; the only console use of `getKbActivity` is the graph Home-orbit queue. Worker tokens get 403 on every activity route today (presence, stats, `/v1/kb/activity`, and no activity frames on `/v1/events`).
- **Memory receipts** are files `receipts/<wolf>/<denTopicId>-<hash10>.md`; `GET /v1/contributions/receipts` returns `{curated}` from processed file names. The key (from, denTopicId, hash) joins contribution to decision inside the KB ledger. No code joins a receipt to the decision event today; that join is new if wanted.
- **Console memory pulses** (`observation_captured`, `record_written`, `topic_archived`, `sweep_item`, in `graph-activity.ts`) are live only.
- **Lost today:** thread, subagent, memory, curator and owner events are never persisted.

## 2. Proposal

**Read model over three sources,** merged by (ts, id):
1. the work ledger;
2. the KB ledger;
3. a new hub file, `ledger/activity.jsonl`, that holds only what no ledger records. All three live in the hub data dir, so the merged reader is a hub reader. The all-local reader (below) reads whatever local files exist: with no hub there is no work or KB ledger, so it shows the machine's own `activity.jsonl` rows only.

**Persisted in the new file** (state changes only):
- memory stages;
- thread and agent state: started, finished, needs-you, answered;
- curator start and done (settled by the owner: persisted, since the KB ledger lacks them);
- handoff and review;
- owner events.

Not persisted: active/idle flips, and KB reads.

**Record shape**

```yaml
ActivityRecord:
  id:
  ts:
  kind:
  actor: {kind, wolf, machine, thread, subagent, owner}   # kind adds `hub` (the curator) to today's wolf|thread|subagent|owner; `machine` is new
  target: {kind, id, domain, workspace, title}
  ref:        # optional, points to the source record
  n:          # optional count
```

No content. `ref` points to the source. The Record is pointed to through `ref`, never copied.

**Memory rows stamp the observation's work and feature ids,** so the feature filter needs no work lookup for memory rows. Other sources resolve the feature at read time.

**Machines** enqueue activity records in the workerd outbox (activity is one item type in the widened queue) and POST batches. **New in F12/F11: the async design and the dedupe.** Ids are client-generated and stable (an ordinary id from the machine, not a hub UUID). The dedupe key is the record `id`; the hub keeps an in-memory set of recent ids, rebuilt on start from the tail of the current monthly file, and drops a repeat. The outbox holds records until delivered; the wolf's own contribution history after delivery is read from the hub's KB ledger. Nothing is lost to a hub outage. Throttle drops happen before the append and are counted in the in-memory stats; that loss mode is separate from the outage one and stays a throttle. Wolf-side emitters (`activity-tap.ts`, `activity-publisher.ts`, `activity-kb.ts`, `activity-memory.ts`) POST directly today; they route through the outbox in F12. Owner events (answered, approved) come from the console posting to the hub in F13.

**Retention.** Never deleted. Monthly files, like the usage ledger. The size shows in Pack health. Archive is manual only.

**Visibility.** The owner sees everything. A worker token may read history for its subscribed workspaces, with the `readableKbDomains` pattern from `/v1/kb/graph` (settled by the owner). **New surface:** today workers read no activity route. Rows from the work and KB ledgers carry no workspace stamp, so the reader resolves item to workspace and domain to workspace at read time; only `activity.jsonl` rows are stamped.

**Filters:** workspace, feature (resolved at read time), item, wolf, machine, thread, kind, KB domain, since and until, cursor. Machine and workspace are stamped from the same place as Usage.

**Routes and CLI**
- `GET /v1/activity/history` (new in F11, with a `routes.ts` entry and client SDK wiring). `/v1/kb/activity` reuses the same reader.
- **Console.** F11 builds a minimal Activity history page (settled by the owner), since no KB activity page exists to reuse.
- `POST /v1/activity` appends persisted kinds first, then publishes (write, then fan out), so a crash cannot lose an event that was already shown live. Drops are counted in the stats. (Ingest stays a throttle; the append is added to the route.)
- `wolfpack activity [...] [--follow]`.

**Graph link.** Clicking a graph node opens its history, keyed by the same node ids. `target.kind` gains `machine` and `workspace` (today: kb-entry, kb-section, work-item, thread, domain); step 11 and this step share the id mapping.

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
- how a new persisted verb is versioned: older hubs drop unknown verbs per event (`ACTIVITY_VERBS`), so a bump rule is needed (F1b, F11).

## Verified against code

Date: 2026-12-01. Report: `verify/12.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- Fixed: no console KB activity page exists today; the minimal page lands in F11. Receipts join corrected. The KB ledger file named. Presence and `curate-*` wording corrected.
- Worker visibility is marked new (workers get 403 on all activity routes today); `curate-start`/`curate-done` persist in `activity.jsonl`.
- `ingest()` is synchronous with no dedupe: the append-then-publish rework, client-generated ids and the dedupe key (record `id`) are marked new in F11/F12.
- The outbox is stated as one widened workerd-owned queue; step 13 owns it, with no circular reference. The unread items are closed: memory frames in `protocol/src/schemas.ts` mapped by `activity-memory.ts`; `kb-revisions` is a file-sync log, not history.
- Builds-in lines updated to split features.

Open for the build:
- Owner-event emitter: console post for "answered" (F13, F11).
- `ref` to the Record points at text that is rewritten whole; settle a stable pointer (F11).
- Pack health size row overlaps step 10's usage-ledger row (F11, F10).
- Tests that pin today: `hubd.activity*.test.ts`, `hubd.kbactivity*.test.ts`, `hubd.events.test.ts`, `live-activity-api.test.ts`, `activity-memory.test.ts` (F11).
