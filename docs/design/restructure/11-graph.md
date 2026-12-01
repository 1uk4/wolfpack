# Step 11: Live systems graph

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F11. Depends on F5, F7, F8 and F12 (the activity transport and the wolf-side presence fields). It does not depend on F10: the cost node moves to the post-cutover usage-views feature. See [14-plan.md](14-plan.md).

The graph is the live view of the pack: what is open or touched now. History belongs to Activity (step 12). The graph is live; Activity is history.

## 1. Today

- **Activity channel:** `POST /v1/activity` exists. It is the live pack-map channel (`hubd/src/activity/`), with 23 verbs, actor and target kinds, and no message or entry bodies (titles and short labels do cross the wire: `actor.title` and `target.title` up to 120 characters, `section` 80, `sectionTitle` 120, `ref` 80). Ingest has a per-token rate limit of 20 events a second, burst 100, and a 64 KB body cap. `GET /v1/activity/presence` returns presence with an expiry, and `GET /v1/activity/stats` returns counts.
- **Events stream:** `/v1/events` carries `work.changed`, `kb.changed`, `wolf.presence` (replayable) and `pack.activity` (no id, not replayable).
- **Health and registry:** `/healthz` plus the hub host's presence; inventory (versions); the registry (hosts, wolves, KB domains).
- **Graphs that exist:** `/v1/kb/graph` (KB entries plus work-item and den nodes; no machine, wolf or thread nodes) and the console's task graph (model `core/work/task-graph-layout.ts`, view `components/work/task-graph.tsx`, one feature).
- **Hub graph cache** (`hubd/src/server.ts`, around lines 711 to 725): a 16-entry map keyed on KB and work revisions plus flags, with a 30 second safety TTL, built by `buildKbGraph`.
- **Console pulses** (`core/graph/graph-activity.ts`): `eventNodeIds` maps memory events to `ent:`, `work:` and `den:` ids, and a burst coalescer pulses nodes. It takes memory event frames only. The live overlay (`core/graph/live/*`, `components/graph/live/live-client.ts`, `server/pack/live-activity-api.ts`, `presence-api.ts`) already consumes `pack.activity` and presence snapshots, and the owner-viewing publisher posts presence.
- **Console KB model** (`kb-graph-model.ts`): pure (`toCanvasData`, `?focus=`).

**Gaps:**
- There is no systems graph, no `wolfpack graph`, no queue depth, and no workspaces or usage on any graph.
- The hub knows machines, wolves, threads and presence. The console draws KB entries and work items. Nothing joins them.
- The console does consume presence today, through the live overlay. The new map reuses and feeds that overlay (section 2, Library).

## 2. Proposal

**`PackGraph {v, pack, at, nodes, edges}`**
- Nodes: hub, machine, wolf, thread, workspace, item, KB domain, memory pipeline. Usage is an attribute, not a node.
- Edges: hosts, runs, bound-to, child-of, depends-on, in, reads/writes.
- Status uses one vocabulary, `GraphNodeStatus`.
- Shape and counts only. No content.

**Data**
- `GET /v1/graph?scope=pack|workspace|feature|wolf&depth&include`, composed by the hub from existing stores.
- Built on request and cached for 5 seconds, keyed on KB and work revisions (the same pattern as the KB graph cache).
- Deltas come from the existing events stream, with a refetch on resync. `PackGraph.v` is the shape version of the payload only; the wire contract version stays `X-Protocol-Version` (step 6).
- **Read scoping.** `/v1/graph` honours per-domain (workspace) read scoping like `/v1/kb/graph`: a worker token's `scope=pack` is filtered to its subscribed workspaces (settled by the owner). Route tests cover this.

**Live fields**
- Presence, running threads and queue depth (a new field). Live fields are not in the revision-keyed snapshot cache: the snapshot carries structure, and presence and running state are layered from `/v1/events` and `pack.activity` on the client (refetch on resync). Node kinds with no event (machine, workspace, memory pipeline) are refetch-only; workspaces come from the `pack.yaml` inventory (step 3).
- **Thread nodes** show messages waiting, the current step and the bound task. These are new small presence fields with no content. **Messages waiting is sent by the wolf with its heartbeat**, because only wolfd knows its submit queue (settled by the owner). The emitter change is in wolfd (`activity-tap.ts`, `activity-publisher.ts`), so F11 depends on F12. No per-thread waiting count exists today.
- **Cost:** not in F11. Cost on wolves, machines, threads and items moves to the post-cutover usage-views feature (step 10 §5). `/v1/activity` has no cost field.

**Size.** Only what is open or touched now. Nothing historical.

**Library.** `@wolfpack/graph`, pure: `buildGraph` and `applyDelta`. The console task graph becomes a view over it. `core/graph/live/*` is kept and fed from the new data in F11; migrating it onto `@wolfpack/graph` is later work, with no rewrite in F11 (settled by the owner). The contract comes first: `GraphNodeStatus` and the thread presence fields in `activity.ts`, before `buildGraph`.

**CLI.** `wolfpack graph [--scope] [--json] [--watch]`.

**All-local.** The same route, with `buildGraph` over local files.

**Console.** The map is a pure client. The KB graph page keeps its dense view. The map shows one node per KB domain. Keep the existing node id prefixes (`ent:`, `work:`, `den:`), so the pulses keep working. Clicking a node opens its history in Activity (step 12), which F11 builds as a minimal history page. The node ids (`ent:`, `work:`, `den:` plus the new kinds) are the join key; step 12's `target` carries the matching kind and id. Machine and workspace targets are new kinds in step 12.

**Usage correction.** `/v1/activity` carries no cost. Hub usage totals use `POST /v1/usage` (step 10).

## 3. Decisions

Settled by the owner on 2026-11-30:
1. The graph is live; Activity is history. Both are draft settled.
2. Thread nodes show messages waiting, the current step and the bound task.
3. The snapshot is built on request and cached 5 seconds, keyed on revisions.
4. The map shows only what is open or touched now.
5. Cost on every node waits for the post-cutover usage-views feature (reworded in the 2026-12-01 fold-in; F11 has no usage dependency).

## 4. Unread

Check these at build time:
- the hub activity code beyond its first lines;
- the status vocabulary names (`GraphNodeStatus` is a proposal);
- queue depth: where it is counted (the wolf submit path; see section 2).

## Verified against code

Date: 2026-12-01. Report: `verify/11.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- Section 1 fixed: the task graph files, the console live overlay that already consumes `pack.activity` and presence, `/v1/kb/graph` content, and the "no content" wording (titles and labels do cross the wire).
- Live fields are layered from events on the client, not cached in the 5 second revision-keyed snapshot; refetch-only node kinds named.
- Owner answers applied: keep and feed `core/graph/live/*`; the wolf sends messages-waiting with its heartbeat; `/v1/graph` honours per-domain scoping.
- Cost removed from F11 (post-cutover usage views); F11 depends on F12, not F10. A minimal Activity history page is built in F11.

Open for the build:
- `GraphNodeStatus` names, mapped from `thread-active`/`thread-idle`, thread `queued`/`running` and wolf online/offline (F11).
- Where the wolf counts its submit queue; the submit path was not located (F12, F11).
- Node-id mapping between graph ids and Activity `target` kinds (F11).
- Tests that pin today: `hubd.kbgraph.test.ts`, `hubd.activity.test.ts`, `console/tests/core/graph/*`, `render-task-graph.test.tsx` (F11).
