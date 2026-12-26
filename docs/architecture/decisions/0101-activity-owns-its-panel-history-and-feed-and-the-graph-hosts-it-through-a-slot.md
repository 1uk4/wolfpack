# 0101: Activity owns its panel, history and live feed; the graph hosts the panel through a slot

Status: superseded by 0115 (was accepted: work-wolfpack-Oc7PlBj, F17d)

## Context

On the old console the activity feed lived inside the graph (`components/graph/live/activity-feed.tsx`), and the history page, the presence route and the live feed each had their own `/api/activity/*` route. In the new console each system owns its folder and may import only that folder and `src/shared` (lint rule `console-a11y/no-cross-system-import`). Graph must not import Activity, and switching Activity off must not break Graph. The hub gained `GET /v1/activity/presence` and `GET /v1/activity/history` (F11) and sends `pack.activity` frames on `GET /v1/events?activity=1`.

## Decision

- **Activity owns the product.** The panel (tabs All / KB / Memory, unseen badge, replay, phone sheet), the history page (`/activity`, filters in the hash, Load more) and the live feed view live in `src/systems/activity`. Reads go through the SDK: `api.activity.presence()` and `api.activity.history()`; the Memory tab reads `api.memory.status` once per wolf and `api.kb.curationPlan` once, and everything after that comes from events (no poll).
- **Slots.** A manifest may list views under `slots` (`src/shared/manifest.ts`, `src/shared/slots.tsx`). Graph renders the views of every enabled system for `graph.overlay` (a layer over the map) and `graph.toolbar` (a button in the map toolbar row) and hands each a small host API (`GraphSlotHost`): `highlight(h)`, `flyTo(ids)`, `nodesOnMap(ids)`, the overlay settings and the wolf names. Graph imports no contributor. A system that is switched off (hidden-systems pref, read when the graph page mounts) contributes nothing; the graph's own live overlay does not depend on it.
- **One `pack.activity` stream.** The graph's live overlay and the Activity feed both subscribe `pack.activity` through the shared event hub, which counts its subscribers: one connection, `activity=1` while anyone listens. The Activity panel subscribes only while the graph's Live switch is on and the panel is mounted.
- **Shared pieces.** What both systems need lives in `src/shared/activity-feed`: the feed formatter, thread key and feature-of-thread; the panel and Memory-tab helpers (`activity-panel.ts`, `memory-tab.ts`); the presence source (capped retry; wakes on online/focus only while a retry is pending) and `classifyFailure`. The graph overlay seeds from the presence snapshot through the same source.
- **Panel state is per device.** Open, tab and the seen mark are kept in `localStorage` under the keys the graph used (`wolfpack.graph.activityFeed.{open,tab,collapsed}`, `wolfpack.graph.activity.seenUpTo`), not in hub prefs: hub keys are lowercase only and the state describes this screen.
- **Event stream.** With only `pack.activity` wanted the hub asks for `types=pack.revision` (an absent `types` means every event). Switching `activity=1` on or off while other topics stay reopens the stream from the last event id and does not resync: the replay buffer holds every event of the unchanged types, and activity frames are live only (a consumer reseeds from the presence snapshot). Any change of the `types` set still reopens fresh with a `resync`. This costs one reconnect per activity flip.
- **Graph focus.** `#/graph?focus=<node id>` (the graph manifest's `links.focus`) centres and rings that node once the map holds it. Activity history rows and the panel link there.

## Consequences

- Activity can be switched off without touching the graph; the button, panel and Activity page go, the overlay and its subscription stay.
- The graph host API is the only contract between the two systems; a new contributor (a second overlay) needs no graph change.
- Deleting the old routes `/api/activity/stream`, `/api/activity/presence` and `/api/activity/history` is F18.
