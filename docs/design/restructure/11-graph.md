# Step 11: Live systems graph

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F11. See [14-plan.md](14-plan.md).

The graph is the live view of the pack: what is open or touched now. History belongs to Activity (step 12). The graph is live; Activity is history.

## 1. Today

- **Activity channel:** `POST /v1/activity` exists. It is the live pack-map channel (`hubd/src/activity/`), with 23 verbs, actor and target kinds, and no content. `GET /v1/activity/presence` returns presence with an expiry, and `GET /v1/activity/stats` returns counts.
- **Events stream:** `/v1/events` carries `work.changed`, `kb.changed`, `wolf.presence` (replayable) and `pack.activity` (no id, not replayable).
- **Health and registry:** `/healthz` plus the hub host's presence; inventory (versions); the registry (hosts, wolves, KB domains).
- **Graphs that exist:** `/v1/kb/graph` (KB only) and the console's task graph (`task-graph.ts`, one feature).
- **Hub graph cache** (`hubd/src/server.ts`, around lines 711 to 725): a 16-entry map keyed on KB and work revisions plus flags, with a 30 second safety TTL, built by `buildKbGraph`.
- **Console pulses** (`core/graph/graph-activity.ts`): `eventNodeIds` maps memory events to `ent:`, `work:` and `den:` ids, and a burst coalescer pulses nodes. It is not wired to `pack.activity`.
- **Console KB model** (`kb-graph-model.ts`): pure (`toCanvasData`, `?focus=`).

**Gaps:**
- There is no systems graph, no `wolfpack graph`, no queue depth, and no workspaces or usage on any graph.
- The hub knows machines, wolves, threads and presence. The console draws KB entries and work items. Nothing joins them.
- It is unconfirmed whether the console consumes presence.

## 2. Proposal

**`PackGraph {v, pack, at, nodes, edges}`**
- Nodes: hub, machine, wolf, thread, workspace, item, KB domain, memory pipeline. Usage is an attribute, not a node.
- Edges: hosts, runs, bound-to, child-of, depends-on, in, reads/writes.
- Status uses one vocabulary, `GraphNodeStatus`.
- Shape and counts only. No content.

**Data**
- `GET /v1/graph?scope=pack|workspace|feature|wolf&depth&include`, composed by the hub from existing stores.
- Built on request and cached for 5 seconds, keyed on KB and work revisions (the same pattern as the KB graph cache).
- Deltas come from the existing events stream, with a refetch on resync.

**Live fields**
- Presence, running threads, queue depth (a new field) and cost today.
- **Thread nodes** show messages waiting, the current step and the bound task. These are new small presence fields with no content.
- **Cost:** on wolves and machines now. On threads and items once Usage lands (step 10).

**Size.** Only what is open or touched now. Nothing historical.

**Library.** `@wolfpack/graph`, pure: `buildGraph` and `applyDelta`. The console task graph becomes a view over it.

**CLI.** `wolfpack graph [--scope] [--json] [--watch]`.

**All-local.** The same route, with `buildGraph` over local files.

**Console.** The map is a pure client. The KB graph page keeps its dense view. The map shows one node per KB domain. Keep the existing node id prefixes (`ent:`, `work:`, `den:`), so the pulses keep working. Clicking a node opens its history in Activity, keyed by the same ids.

**Usage correction.** `/v1/activity` carries no cost. Hub usage totals use `POST /v1/usage` (step 10).

## 3. Decisions

Settled by the owner on 2026-11-30:
1. The graph is live; Activity is history. Both are draft settled.
2. Thread nodes show messages waiting, the current step and the bound task.
3. The snapshot is built on request and cached 5 seconds, keyed on revisions.
4. The map shows only what is open or touched now.
5. Cost on wolves and machines now; on threads and items after Usage.

## 4. Unread

Check these at build time:
- the hub activity code beyond its first lines;
- whether the console reads presence today;
- the status vocabulary names (`GraphNodeStatus` is a proposal);
- queue depth: where it is counted.
