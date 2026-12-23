# Graph and Activity

Status: as built by F11 (`work-wolfpack-wj8jsEO`), one section per task. Known gaps are listed at the end.

This page describes, as built, the live systems graph (`GET /v1/graph`, `@wolfpack/protocol/graph`, `wolfpack graph`) and the persisted Activity history (`ledger/activity.jsonl`, `GET /v1/activity/history`, `wolfpack activity`, the console history page). The design lives in the restructure docs, which are frozen:


Related as-built pages: [contract.md](contract.md) (routes, errors, events), [pack.md](pack.md) (presence, link frames), [workerd.md](workerd.md) (outbox), [sdk.md](sdk.md). Decisions: 0050 to 0054 in [decisions/](decisions/).

## As built: contract (task 2, `work-wolfpack-MfQN0Ui`)

Built in `packages/protocol/src/` (decisions 0050 to 0054). Schemas only; nothing here persists or builds anything.

- **`graph.ts`.** `PackGraphSchema` `{v: 1, pack, at, nodes, edges}` (strict). Node kinds `PACK_GRAPH_NODE_KINDS`: `hub`, `machine`, `wolf`, `thread`, `workspace`, `kb-domain`, `kb-entry`, `work-item`, `den-topic`, `memory-pipeline`. Node status `PACK_GRAPH_NODE_STATUSES`: `active`, `idle`, `queued`, `offline`, `needs-you` (decision 0050). Edge kinds `hosts`, `runs`, `bound-to`, `child-of`, `depends-on`, `in`, `reads`, `writes`. A node carries `id`, `kind`, `label` (max 120), optional `status`, `workspace` and `counts` (non-negative integers; never content). `PACK_GRAPH_REFETCH_ONLY_KINDS` (`machine`, `workspace`, `memory-pipeline`) are kinds no event announces: a client refetches.
- **Node ids** (`PACK_GRAPH_ID_PREFIXES`, decision 0052): `ent:`, `work:`, `den:<wolf>:<topic>` keep the console's existing ids; new are `mach:`, `ws:`, `thr:`, `dom:`; `hub`, `wolf:<name>` and `memory-pipeline` are fixed. `packGraphIdToActivityTarget(nodeId)` and `activityTargetToPackGraphId(target)` map between a node id and an Activity target `{kind, id}` (bare id); they return null for kinds with no target (den topics, wolves, hub, memory pipeline) and for `kb-section`.
- **`activity.ts`.** `ACTIVITY_TARGET_KINDS` gains `machine` and `workspace`. The Activity stats body gains optional `ledgerBytes`.
- **`activity-record.ts`.** `ActivityRecordSchema` (strict; the row of an activity ledger file, no content, no dollars), `ActivityRecordRef` `{itemId, revision}` (full work id plus revision; schema only, no writer yet), `ACTIVITY_PERSISTED_VERBS` (`bound`, `unbound`, `subagent-spawned`, `subagent-finished`, `contribution`, `shipped`, `needs-you`, `answered`, `work-handoff`, `work-reviewed`, `memory-observe`, `memory-consolidate`, `memory-promote`, `curate-start`, `curate-done`; decision 0054), `parseActivityRecordBatch` (keeps valid records, counts the rest), `ActivityHistoryQuerySchema` / `ActivityHistoryPageSchema`, `ActivityAnsweredSchema` (the owner "answered" event; schema only, no emitter until F13), and `ACTIVITY_PERSIST_CAPABILITY` (`activity.persist.v1`, decision 0053).
- **`presence.ts`.** `PresenceThreadSchema` gains optional `waiting` (0 to 9999), `step` (max 32) and `task` (full work id, max 64), so an older wolf still parses.
- **Events** (`v1/events.ts`, `parseHubEvent`). `activity.recorded` `{recordId, verb, workspace?}` and `graph.changed` `{kinds, revision}` (kinds non-empty); both strict. Routes `hubGraph` and `hubActivityHistory` in `routes.ts`.

## As built: messages-waiting emitter (task 3)

Built (`work-wolfpack-HAOxSq6`; `packages/wolfd/src/wolfd/{thread,activity-tap,server}.ts`, `packages/workerd/src/services/presence.ts`; decision 0051).

- **Source.** Each wolfd thread exposes `waitingCount`, the messages accepted at the submit entry that no turn has taken yet. The activity tap keeps a short fixed step label per busy thread (`running`, `tool`; never conversation text) and `presenceThreads()` returns `{id, waiting, step, task?}` for each busy thread (`task` is the bound work item's full id). Waiting is capped at 9999.
- **Path.** wolfd serves those rows in the `/healthz` body when the activity lane is on (`WOLFPACK_ACTIVITY_LANE`). workerd probes `/healthz`, parses each thread row on its own with `PresenceThreadSchema` (unknown keys stripped, invalid rows dropped) and sends them in the presence report. Offline wolves carry no threads. The fields never enter the inventory entry.
- **Hub.** `GET /v1/presence` returns them under each wolf's `threads` (existing route; ids and counts only).

## As built: `@wolfpack/protocol/graph` (task 4)

Built (`work-wolfpack-NmjCr51`) as `packages/graph`; moved into protocol as `packages/protocol/src/graph`, subpath export `@wolfpack/protocol/graph` (`work-wolfpack-W8dhkwA`). Pure, no I/O, uses only the protocol schemas.

- **`buildGraph(input): PackGraph`.** `GraphInput` is plain data: `pack`, `at`, `machines`, `workspaces`, `wolves` (name, machine, workspaces), `threads` (id, wolf, label, workspace, bound `task`), `kbEntries` (`state` `open` or `touched` drawn, `idle` dropped; optional `touchedBy` gives `reads`/`writes` edges), optional `workItems` (only `open` ones drawn; `child-of` and `depends-on` edges only between drawn items) and optional `memory` (a `memory-pipeline` node with a `pending` count, `den:` topic nodes with entry counts). Edges: hub `hosts` machine, machine `hosts` wolf, wolf `in` workspace, wolf `runs` thread, thread `in` workspace, thread `bound-to` work item, entry `in` domain. A `dom:` node carries the count of drawn entries. Nodes and edges are sorted by id, so the output is byte-stable. Live fields (presence, running, waiting) are not input.
- **`applyDelta(graph, delta): {graph, refetch}`.** Deltas `upsert` (node plus edges), `patch` (status and counts), `remove` and `changed` (the `graph.changed` event). Pure: it returns a new graph. `refetch: true` means the delta could not be applied here: any `changed`, anything on a refetch-only kind, or a patch for an unknown node.

## As built: `GET /v1/graph` (task 5)

Built (`work-wolfpack-jpbE1NJ`; `packages/hubd/src/services/graph/graph-snapshot.ts`, `server.ts` `graphBody`; SDK `getGraph`).

- **Route.** `GET /v1/graph[?workspace=<id>]`, response `PackGraph`. Structure only, no live fields. Owner and device tokens see every workspace and machine; a worker token sees only the workspaces its host's wolves subscribe to, the wolves on its own host and that host. A workspace the caller cannot see is a 404, identical to one that does not exist.
- **Inputs.** Machines from the hub registry (hosts and `pack.yaml` machines; the worker's own host), wolves from the registry (not retired), workspaces from the KB domain directories and `pack.yaml`, KB entries from `buildKbGraph` on the hub's read-only KB copy.
- **Cache.** Serialised snapshots, keyed on the token scope (all, or the worker's host), the visible workspaces, each domain's KB head (epoch and revision), the work revision and the pack revision. Hub option `graph`: `cacheMs` (default 5000), `cacheEntries` (16, oldest dropped first), `maxEntries` (KB entries drawn, newest first by `updated`, default 200; they are drawn as open because the hub keeps no per-entry touch state).
- **Work items (F7 seam closed, `work-wolfpack-jpbE1NJ`).** `loadGraphWorkItems(items, now, touchedDays)` maps the rows `queryWorkItems` returns (the same store and shaping `GET /v1/work` serves, read in process; archived and graduated rows are already left out) for the visible workspaces only, so a worker never sees another workspace's items. Shape only: `{id, domain, title, open, partOf, dependsOn}`; containers are skipped. Open means the stage is not complete (shipped, live, cancelled). Touched means a complete item whose `updated` day is within `touchedDays` days (hub option `graph.workTouchedDays`, default 0 = off, so only open items are drawn); touched items are drawn as open. `child-of` and `depends-on` edges join drawn items only. The cache key carries the work revision, which every landed work write bumps, so a work change shows at once, inside the 5 s window.
- **Workspace groups (0119).** A work item has a `work → ws` `in` edge to its workspace. The console reads these as workspace bubbles that group the workspace's work items and KB entries (`apps/console/src/systems/graph/model/workspace-groups.ts`).
- **Branch tree.** `GET /v1/workspaces/:id/branches` is answered by wolfd (cached 5 s, at most 40 branches) and relayed by the hub to the first subscribed wolf whose host is online (503 when none is). It is outside the cached `/v1/graph` snapshot. A folder workspace has no `status` capability and answers 404. The graph page reads it through the SDK. The console builds the tree in `systems/graph/model/branch-tree.ts`; its `br:<ws>:<branch>` node ids are console-local and never in the hub graph. The canvas draws the tree inside the workspace's bubble: branch nodes join the group (no separate workspace node); home hangs off the workspace, features off home, tasks off their feature (hierarchy edges); a feature with a work item links to it. Colours: green ahead, amber behind, orange both, blue even, merged grey with a dim ring; labels `+a/-b` at zoom. Click opens the live thread, else the work item. Fetched via the SDK `workspaces.branches` for up to 12 workspaces (404 means none), refetched on `graph.changed` and every 30 s while visible.
- **Live.** The hub's work-append hook (the one that emits the typed `work.*` events) also calls `graphChanged(["work-item"])`; the bus coalesces it like the other kinds (`graphEventCoalesceMs`). `wolfpack graph --watch` already refetches on `graph.changed`. The console graph does not read `/v1/graph` yet (see gaps).
- **Not on the hub snapshot.** `threads: []` (the hub keeps no thread inventory; thread nodes come from the client's live layer) and no `memory` (no hub memory-pipeline state).

## As built: the live overlay (task 6)

Built (`work-wolfpack-co8Tvn9`; then `apps/console/src/core/graph/live/` and `src/server/pack/live-activity-api.ts`. In the static shell the overlay is `apps/console/src/systems/graph/model/live/` and the snapshot is the hub's `GET /v1/activity/presence`, read by `src/systems/activity/service.ts`; the old server route and its presence join below were deleted in F18).

- **Targets.** `live-targets.ts` maps `machine` and `workspace` Activity targets to `mach:` and `ws:` node ids, so pulses reach those nodes.
- **Presence join.** The console's presence snapshot route calls `GET /v1/presence` best effort (5 s timeout; any failure answers the snapshot as is) and adds `threadReports` (`{wolf, id, waiting?, step?, task?}`, only threads that report something). `live-state` joins each report onto its live thread: `waiting` and `step` onto the thread, and `task` as its bound work item when the thread is bound to nothing (so the existing work tether finds it). Reports for unknown threads are ignored.
- **`presenceThreadOverlay`** (`pack-presence.ts`, pure) turns thread presence into what the overlay draws: status from the closed set (`needs-you`, else `queued` when `waiting > 0`, else `active`, else `idle`), `waiting`, `step`, and a `work:` node id only when that node is on the map.
- The overlay still draws from `/api/activity/*` and the console's own graph data; it does not yet consume `GET /v1/graph` (see gaps).

## As built: activity store and merged reader (task 7)

Built (`work-wolfpack-vZRXUDF`; `packages/hubd/src/services/activity/store.ts`, `history.ts`).

- **Files.** `<dataDir>/ledger/activity-YYYY-MM.jsonl` (`activityLedgerFile` in `@wolfpack/kb-core` (`paths.ts`), beside the work and KB ledger paths). One `ActivityRecord` per line, append only, never deleted. The month is the UTC month of the hub clock at append, not the record's `ts`, so a record replayed after an outage still lands in a file the start-up scan covers.
- **Store.** `createActivityStore({dataDir, now?, recentMax?, tailRows?})`: `append(record)` returns `stored`, `duplicate` (same `id`) or `invalid` (not a persisted verb or not an `ActivityRecord`); the write is synchronous. `readAll()`, `sizeBytes()` (total bytes; `GET /v1/activity/stats` returns it as `ledgerBytes`, see gaps).
- **Reader.** `createActivityHistory({roots, store, workspaceOf, workDomainOf?, entryDomainOf?, workRows?}).read(query)` merges activity, work-ledger and KB-ledger rows, newest first by (ts, id). Query: `workspaces` (set; an empty set matches nothing), `verb`, `actor` (wolf name, else actor kind), `target` ({kind?, id}), `since`/`until` (epoch ms, inclusive), `limit` (default 50, max 200), `cursor` (opaque). Result `{rows, nextCursor?}`. The work and KB ledgers carry no workspace stamp: `workspace` and `domain` are resolved at read time through the resolvers. An unreadable ledger contributes nothing. KB rows are `kb.entry_written`, `kb.entry_retired`, `kb.entry_managed`; work rows use the work event type as verb and the event's `by` as actor.

## As built: `POST /v1/activity` (task 8)

Built (`work-wolfpack-fvy3F6b`; `activity/ingest.ts`, `derive.ts`, `server.ts`).

- A persisted verb (`ACTIVITY_PERSISTED_VERBS`) is appended to the store before it is published; a crash between the two leaves the row on disk. If the disk write fails the error is logged and the event is still shown live; its id is then remembered in a small in-memory "shown but not stored" set (1000 ids), so the outbox retry persists the row (the store never saw the id) without showing it a second time. A worker's `domain` and `target.domain` (and a `domain` target) naming a workspace its host's wolves do not subscribe to are cleared before anything is stored or shown; the event itself is kept. Owner and device posts are unchanged. Active/idle flips, KB reads and the other non-persisted verbs only publish.
- Dedupe is on the record `id` (the outbox sender also sends it as `Idempotency-Key`). The store holds a bounded set of recent ids, rebuilt on start from the last rows of the current and previous month's files. A replayed id is stored once and not published a second time; it still counts as accepted, so the sender stops retrying. The window is bounded by design (the tails of the current and previous month's files, at most `activityTailRows` each, and `activityRecentIds` in memory): a replay older than that is stored again, which is accepted. History reads cache the merged, sorted rows under a signature of the three sources (activity bytes, work-ledger and KB-ledger mtime and size) and page the cached array; a change to any source rebuilds it. Settings (hub options): `activityRecentIds` (default 20000), `activityTailRows` (default 5000). Nothing new is switchable: persistence is always on, and the throttle and counted drops are unchanged.
- `curate-start` and `curate-done` from the hub curator are appended by the deriver (`onSweep`) before they are queued for fan-out. Work-derived `contribution`/`shipped` and `kb-write` are not persisted: the work and KB ledgers cover them.
- The real-hub dedupe test in `packages/workerd/src/services/activity-feed.test.ts` is live.

## As built: hub events `activity.recorded` and `graph.changed` (`work-wolfpack-fvy3F6b`)

- **`activity.recorded`.** Published on `/v1/events` right after a persisted activity record is newly appended (`POST /v1/activity` and the hub-derived `curate-start`/`curate-done`). Payload `{recordId, verb, workspace?}` (the record's domain); the envelope carries the same workspace. A replayed id, a non-persisted verb or a failed disk write publishes nothing.
- **`graph.changed`.** Payload `{kinds, revision}`; `revision` is a per-boot counter. Emitted on a KB commit (`kb-domain`, `kb-entry`) and on every pack registry write, which also bumps `pack.revision` (`machine`, `wolf`, `workspace`: new or retired wolf or host, shape change). Never on presence or liveness flips. Coalesced per kind: the first change goes out at once, later ones inside the window merge into one trailing event. Setting: hub option `graphEventCoalesceMs` (default 1000).
- **Scope.** Owner and device tokens get both; wolf and machine scopes do not (their allowed groups omit `activity` and `graph`).

## As built: `GET /v1/activity/history` (task 9)

Built (`work-wolfpack-qzIQfSc`; `server.ts` case `hubActivityHistory`, `routes.ts`, `activity-record.ts`, `packages/client`).

- **Route.** `GET /v1/activity/history`, response `{rows, nextCursor?}` (`ActivityHistoryPageSchema`; rows are the merged reader's rows). Query (strict, unknown keys are a 400): `verb`, `actor` (wolf name, else actor kind), `targetKind`, `targetId`, `workspace`, `since` / `until` (epoch ms, inclusive), `limit`, `cursor`. Newest first.
- **Visibility.** Owner and device tokens see every row, including rows with no workspace. A worker token sees only rows whose workspace is one of the KB domains its host's active wolves subscribe to (`readableKbDomains`). A `workspace` filter the caller cannot read answers `200 {rows: []}`, byte for byte what a workspace that does not exist answers, so there is nothing to probe. The scope policy lists the route as handler-checked (the handler decides).
- **`workspaceOf(domain)`.** A KB domain id IS its workspace id: pack.yaml `workspaces` is keyed by name. The resolver returns the domain when the pack still lists it, else nothing (a retired domain's old rows have no workspace and show to owners only). Work rows keep reading the work ledger directly.
- **Limits.** Hub options `activityHistoryLimit` (default page size, 50) and `activityHistoryMaxLimit` (largest page, 200).
- **SDK.** `getActivityHistory(query?)` returns `ActivityHistoryPage`; `postActivity(batch, {idempotencyKey?, timeoutMs?})` returns `{status, ok, accepted?, dropped?}` and returns, rather than throws, on 401, 403 and 404. The wolfd activity publisher uses `postActivity`; the raw-fetch row of decision 0001 is retired.
- **`/v1/kb/activity` is unchanged.** Its answer is the curator dashboard (lane, sweep state, decisions per domain), not a row list, so it does not read the merged reader and a worker token still gets 403.

## As built: console Activity history page (task 10)

Built (`work-wolfpack-vIPcNeB`; then in the old Next console. In the static shell: `apps/console/src/systems/activity/views/ActivityPage.tsx`, `model/history-query.ts`, and `service.ts`, which reads `GET /v1/activity/history` directly; the old `app/api/activity/history` proxy was deleted in F18).

- **Page.** `/activity`, reached by URL and from the "History" button on a graph pane card (the new navigation is F16's).
- **URL contract.** Filters live in the query string: `verb`, `actor`, `workspace`, `target`, `since`, `until` (the form takes dates; `until` runs to the end of that UTC day). `target` accepts a graph node id (`work:`, `ent:`, `mach:`, `ws:`), a bare full work id (`work-demo-Abc1234`) or `kind:id` (`thread:t9`); the console maps it to the hub's `targetKind` and `targetId` with the shared protocol mapping, and drops a value that maps to nothing.
- **View.** Rows show relative time (`12m ago`, the full time in the `title`, ISO in `dateTime`), actor, verb, target (linked back to its graph node, `/?focus=<node id>`, where the map has one) and workspace. Labelled filter fields, "Load more" on the cursor, empty, loading and error (Retry) states. Controls are 44px targets; the History and Open buttons on the graph pane reach 44px on touch and on phone width.

## As built: CLI `graph` and `activity` (task 11)

Built (`work-wolfpack-d5FCc48`; `packages/cli/src/commands/graph-activity.ts`, `cli/table.ts`; reference in [cli-commands.md](cli-commands.md), summary in [cli.md](cli.md)).

- `wolfpack graph [--workspace <id>] [--json] [--watch]`: the snapshot as nodes by kind with counts and edges. `--scope` is an alias of `--workspace`; the route has only `workspace`.
- `wolfpack activity [--verb] [--actor] [--target <graph-id|kind:id>] [--workspace] [--since] [--until] [--limit] [--json] [--follow]`: history newest first, paged by cursor. `--since` and `--until` take an ISO time or an age (`1h`, `2d`).
- Both go through the SDK only (`getGraph`, `getActivityHistory`, `watchHubEvents`). `--watch` refetches on `graph.changed`, `--follow` on `activity.recorded`; both also refetch on `stream.resync`, and on `work.changed` / `kb.changed` so an older hub without the F11 events still works. The protocol hub event parser yields the two new events. Compatibility: an older hub rejects events whose target is a machine or workspace, one by one (counted as invalid drops), while the rest of the batch is accepted.
- `GET /v1/presence` is pack-wide for every paired scope, but a worker token gets each thread's `task` only when the item's workspace is one its host subscribes to (`step` and `waiting` stay). `presence.changed` events carry focus only.

## As built: tests (task 12)

The seams, one behaviour each (`work-wolfpack-ezgDD3m`):

- **Contract** (`packages/protocol/src/graph/f11-contract.test.ts`, `v1/events.test.ts`): schema literals, the id mapping, tolerant batch parsing, the event parser. `activity.test.ts` stays the seam for the older `ActivityEvent` batch; the record batch is a different parser.
- **`@wolfpack/protocol/graph`** (`build.test.ts`, `delta.test.ts`): fixtures to literal nodes and edges, refetch-only deltas.
- **Hub** (`hubd.graph`, `hubd.activity-persist`, `hubd.activity-history`, `hubd.activity-stats`, `hubd.f11-events`, `activity/history.test.ts`): scoping and cache of the snapshot, append before publish and dedupe, visibility and filters of history, event emission and coalescing, the scope split.
- **wolfd and workerd** (`activity-tap`, `healthz`, `presence`, `activity-feed` with the real-hub dedupe test): counts and step without content, thread rows through the report.
- **Console** (`tests/core/graph/pack-presence*.test.ts`, `tests/core/activity/history-query.test.ts`, `tests/server/pack/activity-history-api.test.ts`, `tests/components/activity/activity-history-view.test.tsx`) and **CLI** (`graph-activity.test.ts`).
- The plan-graph tests (`tests/components/work/render-task-graph.test.tsx`, `tests/core/work/task-graph*.test.ts`) cover the work-item dependency graph on the work board. F11's graph is the Pack graph with its own types and ids, so they are not superseded and are unchanged.

## Known gaps

- **`/v1/kb/activity` is not on the merged reader.** It is the curator dashboard (lane, sweep state, decisions per domain), not a row list.
- **Pack health size row is not rendered.** The hub exposes `ledgerBytes` on `GET /v1/activity/stats`; no console row shows it.
- **The hub snapshot has no thread nodes and no memory pipeline.** The hub keeps no thread inventory and no memory-pipeline state, so `threads` and `memory` are never passed to `buildGraph` there.
- **KB "open" is the newest `maxEntries`.** No per-entry touch state exists on the hub, so every drawn entry is `open`.
- **No `scope=` parameter.** Scoping is by token and the single `workspace` filter.
- **The persisted-verb capability is not advertised.** `ACTIVITY_PERSIST_CAPABILITY` is defined (decision 0053); no hub advertises it in the pack yet.
- **The console graph does not consume `GET /v1/graph` yet.** It still builds from its own data paths (the workspace groups and branch tree above are console-side models); the route, `@wolfpack/protocol/graph` and the CLI use it.

## Design decisions

Settled by the owner during the restructure design; they hold unless a decision record above says otherwise.

### Graph

1. The graph is live; Activity is history. Both are draft settled.
2. Thread nodes show messages waiting, the current step and the bound task.
3. The snapshot is built on request and cached 5 seconds, keyed on revisions.
4. The map shows only what is open or touched now.
5. Cost on every node waits for the post-cutover usage-views feature (reworded in the 2026-12-01 fold-in; F11 has no usage dependency).

### Activity

1. Persist only what no ledger covers, and read it together with the work and KB ledgers.
2. State changes only. No active/idle flips and no KB reads.
3. The owner sees everything. A wolf sees only the workspaces it works in.
4. Keep forever, in monthly files. Show the size in Pack health. Archive is manual.
5. Graph is live; Activity is history.
