# 0093: the graph reads `GET /v1/graph` through the SDK, refetches on `graph.changed`, and carries the 3 Dec tweaks as pure functions

Status: accepted (work-wolfpack-P6KUdPl, F17b task 12; owner ruling 2026-12-03). Superseded in part by the provenance rule (`packages/agents/standards/provenance.md`, decision 0070): the "Port, not rewrite" decision is replaced below. The route, refresh, progress ring, floating wolves, dependency arrows and straight trips decisions stand.

## Context

The old console draws the graph from its own `/api` routes behind a 30 s poll and a server cache, so a graduation or a new thread showed late and a cache could serve stale data after the event. F11 gave the hub `GET /v1/graph` (the pack structure) and the typed `graph.changed` event. The browser client had no op for the route (the route table `V1_ROUTES` did not list it). Five graph changes (a progress ring, floating home wolves, feature wolves pinned on their work node, a dependency-arrow toggle, straight trips) existed only on `wolf/1uk4`, which was not merged; they are specified here and built fresh.

## Decision

- **Route and op.** `GET /v1/graph` (optional `workspace`) joins `V1_ROUTES` with the existing `PackGraphSchema`; the browser client gets `api.graph.get`. The hub already serves it; nothing changes on the hub.
- **Refresh.** `graph.changed` is a hub topic (`graph.changed` in `DEFAULT_TOPIC_TYPES`) and the Graph system lists it in `topics`. The graph source reads once on start, then again on each event and on `resync`. One read is in flight at a time; an event that arrives during a read asks for exactly one more, so the last answer shown is never older than the last event. No timer, no cache.
- **Progress ring.** Computed from the KB graph the page draws (`api.kb.graph`): its work nodes carry the stage and its hierarchy edges say who is whose child, so per parent the completed children (stage shipped, live or graduated) over counted children come from the same payload; archived children count in neither. No `GET /v1/work` read is needed, so there is no second cache to keep fresh.
- **Floating wolves.** A home wolf settles at the weighted middle of its pulls (den 1, bound feature wolves 0.5, entries it reads or writes 0.5) on a critically damped spring, is kept clear of the den and of other wolves, and can be dragged. A drop saves `home:<wolf>` in the pref `console.graph-positions` (ids `home:` and `feature:` are storable; bad ids and non-finite values are dropped). A thread bound to a work item is a feature wolf, pinned on that work node.
- **Dependency arrows.** `depArrows` in the pref `console.render-settings`, default on, also for settings saved before the toggle. The writer keeps the other keys stored under the pref.
- **Straight trips.** A wolf's trip to a target is one leg to the spot beside it; no domain or other stops.
- **Live overlay.** While Graph is on, the view subscribes `pack.activity` (Graph's `consumes`, kept on when Pack is hidden). An event naming a wolf and a drawn target sends that wolf there for the event's `ttlMs`. The hub sends no `pack.activity` v1 event yet (it is in `NOT_YET_EMITTED`), so the overlay idles until it does.
- **Rebuilt clean-room, not ported (replaces the earlier "Port, not rewrite" ruling).** Under the provenance rule the renderer, canvas and the pure modules derived from upstream code were rebuilt from a written spec, under `src/systems/graph/model/` and `src/systems/graph/views/canvas/`; `scripts/provenance-check.mjs overlap` is clean. Behaviour is the old graph's plus the 3 Dec tweaks; the code is new. The old `app/graph` and its server routes stay until F18.
- **Adapter.** `api/adapter.ts` turns the SDK data into what the renderer reads. The drawn map is the KB graph; the pack graph (`api.graph.get`) supplies wolves and threads. Ids differ (`work:<id>` on the KB graph, `work:<work-domain-id>` on the pack graph), so pack ids are mapped to map node ids by `mapNodeId`, never by slicing. A failed pack read leaves the map without wolves; a failed KB read is the page error.
- **Prefs with merge semantics.** Render settings, positions and camera, and groups are read and written through `client.prefs` (`console.render-settings`, `console.graph-positions`, `console.graph-groups`). A write waits for the first read of its key, merges onto the stored value (unknown keys and the stored `live` fields survive a depArrows toggle), runs one at a time, and is skipped when the key could not be read, so an empty map never replaces stored data. Positions are rounded and trimmed oldest-first to stay under the hub's 32 KB key cap.

## Consequences

- A graduation or a new thread shows on the graph as soon as the hub emits `graph.changed`; a hub that does not emit it for a kind (`machine`, `workspace`, `memory-pipeline` are refetch-only kinds) shows it at the next event or reload.
- The page waits for the stored positions and camera before it builds the renderer, then keeps the renderer, its bodies and its camera across refetches.
- The live overlay is built but not attached yet; wiring it to the activity stream is step 4, with the search, node card and groups editor in step 3.
