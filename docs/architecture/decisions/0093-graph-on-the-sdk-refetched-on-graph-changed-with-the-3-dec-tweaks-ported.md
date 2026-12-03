# 0093: the graph reads `GET /v1/graph` through the SDK, refetches on `graph.changed`, and carries the 3 Dec tweaks as pure functions

Status: accepted (work-wolfpack-P6KUdPl, F17b task 12; owner ruling 2026-12-03)

## Context

The old console draws the graph from its own `/api` routes behind a 30 s poll and a server cache, so a graduation or a new thread showed late and a cache could serve stale data after the event. F11 gave the hub `GET /v1/graph` (the pack structure) and the typed `graph.changed` event. The browser client had no op for the route (the route table `V1_ROUTES` did not list it). Five graph changes (a progress ring, floating home wolves, feature wolves pinned on their work node, a dependency-arrow toggle, straight trips) exist only on `wolf/1uk4`, and that branch is not merged.

## Decision

- **Route and op.** `GET /v1/graph` (optional `workspace`) joins `V1_ROUTES` with the existing `PackGraphSchema`; the browser client gets `api.graph.get`. The hub already serves it; nothing changes on the hub.
- **Refresh.** `graph.changed` is a hub topic (`graph.changed` in `DEFAULT_TOPIC_TYPES`) and the Graph system lists it in `topics`. The graph source reads once on start, then again on each event and on `resync`. One read is in flight at a time; an event that arrives during a read asks for exactly one more, so the last answer shown is never older than the last event. No timer, no cache.
- **Progress ring.** The graph payload draws only open work items, so the done children are not in it. Progress comes from the work list (`GET /v1/work`, summary fields): per parent, completed children (stage shipped, live or graduated) over counted children; archived children count in neither.
- **Floating wolves.** A home wolf settles at the weighted middle of its pulls (den 1, bound feature wolves 0.5, entries it reads or writes 0.5) on a critically damped spring, is kept clear of the den and of other wolves, and can be dragged. A drop saves `home:<wolf>` in the pref `console.graph-positions` (ids `home:` and `feature:` are storable; bad ids and non-finite values are dropped). A thread bound to a work item is a feature wolf, pinned on that work node.
- **Dependency arrows.** `depArrows` in the pref `console.render-settings`, default on, also for settings saved before the toggle. The writer keeps the other keys stored under the pref.
- **Straight trips.** A wolf's trip to a target is one leg to the spot beside it; no domain or other stops.
- **Live overlay.** While Graph is on, the view subscribes `pack.activity` (Graph's `consumes`, kept on when Pack is hidden). An event naming a wolf and a drawn target sends that wolf there for the event's `ttlMs`. The hub sends no `pack.activity` v1 event yet (it is in `NOT_YET_EMITTED`), so the overlay idles until it does.
- **Ported, not merged.** The logic is copied as pure functions under `src/systems/graph/model/`, each with literal tests. The old `app/graph` and its server routes stay until F18.

## Consequences

- A graduation or a new thread shows on the graph as soon as the hub emits `graph.changed`; a hub that does not emit it for a kind (`machine`, `workspace`, `memory-pipeline` are refetch-only kinds) shows it at the next event or reload.
- Progress rings need the work list read as well as the graph; a failure of either shows the graph error state.
- The graph is drawn on a 2D canvas with fixed ring positions per kind; the old force layout and group regions are not ported. Groups (`console.graph-groups`) are not used by this view yet.
