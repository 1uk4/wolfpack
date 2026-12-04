# 0072. Needs-you is a hub aggregate read on demand; the model catalog is a built-in hub list

Status: accepted (work-wolfpack-OYclNbI, feature F17a task 5; `GET /v1/models` from work-wolfpack-H1bKCYW). Design: 13-console.md. The needs-you route is built (see "Built" at the end).

## Context

The static console shows what waits for the owner in the shell: pending cards, owner approval requests and conflict cards. The old console built this in its own server by asking every wolf. The static console has no server, so the hub answers.

What the hub knows today:
- Card events (`thread.card-raised`, `thread.card-answered`) are defined in the protocol, but the hub never emits them. Card events travel over the relayed thread stream, which the hub passes through as bytes.
- A wolf serves its pending cards at `GET /v1/wolves/:name/cards` and its threads (with a `needs-you` status and a parent id) at `GET /v1/threads`. The relay already has a bounded fan-out over online wolves (`listThreads`) that reports wolves it could not read.
- wolfd's activity tap already posts the verbs `needs-you` and `answered` to the hub when a card is raised or settled.
- The approvals store lists pending requests, conflict cards included (`kind: "conflict"`).
- `requestFiled`, `requestDecided` and `wolf.state-changed` already fire on the bus.

## Decision 1: `GET /v1/needs-you`

1. **Fan out on read, no index.** An index would need the hub to follow every wolf's thread streams. That is F13/F15-sized work and not needed to answer the question. The handler is async and does no synchronous heavy work (hubd runs on one CPU under a watchdog).
2. **Sources.** Cards: for each wolf on an online host, `GET /v1/wolves/:name/cards` and `GET /v1/threads`, over the relay's collector with bounded concurrency (the same limit as the cross-wolf thread list) and a per-wolf time limit. Approvals and conflicts: the approvals store, pending only.
3. **Stale wolves.** A wolf that is offline, asleep, times out or answers badly is listed in `stale` (by name). The hub keeps the last good answer of each wolf for 60 s and serves its cards from that cache while the wolf is stale, so a down wolf is "down", not "empty". A wolf that is gone from the registry loses its cache. This cache is the only state.
4. **Host thread.** A sub-agent's card is answered from its parent. The hub walks `parentId` over the thread lists to the host thread, with a cycle guard, and sets `hostThreadId` and `hostTitle`.
5. **Shape.** `{ items, counts: { total, card, approval, conflict }, stale, next }`. Items are sorted oldest first (`raisedAt`), with `key` as the tie-break; `limit` and `cursor` page over that order. Keys are `card:<wolf>:<threadId>:<callId>`, `approval:<rid>` and `conflict:<id>`. `counts` covers everything the caller may see, not just the page.
6. **Scope.** The route is in `READERS` (and the wolf verb table), plus an owner check inside the handler: the owner sees everything. Other scopes see only what they can read: approvals and conflicts of workspaces they can read, and cards of wolves they can read.
7. **Event `needs-you.changed`.** A v1 event with a strict, empty payload. Consoles refetch on it and on a resync (notify, then fetch). The hub emits it from existing hooks: the activity `needs-you` and `answered` verbs, `requestFiled` and `requestDecided` (conflict cards are requests), and a wolf going online or offline. The console topic `needs-you` maps to `needs-you.changed` only (the hub coalesces it).
8. **Consequence.** The hub does not emit card events today, so a card reaches the console through the activity verb, and `needs-you.changed` can lag by the activity ingest delay. A console that wants a fresher list refetches on reconnect. If F13/F15 later make the hub emit card events, the event can be emitted from them with no change to the route.

## Decision 2: `GET /v1/models`

1. The hub serves `{ models, source }`: rows of `{ provider, id, label, contextWindow?, free?, default? }`, exactly one default. It is in `READERS` and the wolf verb table (names and context sizes, nothing private).
2. The catalog is a short built-in list in `hubd/src/model-catalog.ts`, written fresh for the static console. It is static data with no I/O, so it cannot stall the event loop.
3. There is no dynamic part yet. `source` is an enum with one value (`builtin`) so a dynamic source (a provider's model list, a wolf's configured models) can be added later by widening the enum and changing `modelCatalog()`, without changing the route.

## Built (needs-you, after the first browser run)

- **Paging is `{items, next}`**, the repo's page shape (`pageSchema`), plus `counts` and `stale`. The first cut said `nextCursor`; the SDK's list shim adds `next: null` to a list answer that has none, and the strict schema then refused the answer (the browser showed "unrecognized key 'next'"). A cursor the hub did not issue is `400 invalid_request`.
- **Wolf tokens.** A wolf token sees the cards of its own wolf (a machine token: the wolves of its host) and the approvals, conflict cards (with their `resolutions`) and held answers of the workspaces it can read. Owner and device tokens see everything.
- **Load limits.** One fan-out is shared by every concurrent read, and its answer is reused for 1.5 s (callers are filtered after the shared read). A wolf's cards and threads are read in parallel, at most 8 wolves at a time. The route waits at most 5 s: a wolf that has not answered by then is `stale` and served from its last good answer. After the response head arrives, a body that stalls for the head limit is cut off. `GET /v1/threads` has no lighter query, so the thread list is read whole (only each thread's title and parent are used); it is the heavy part of a wolf's answer.
- **Coalescing.** `needs-you.changed` is sent at most once per 500 ms, trailing, whatever raised it (the activity verbs, a request filed or decided, a wolf going online or offline). The console topic `needs-you` maps to `needs-you.changed` only, not `request.*`.
- **Approval rows** carry the work item's real `title`, read from the work store in the same read; the headline is "<kind> approval: <title>".
- **Presence heartbeat.** The console sends every 30 s while visible. The hub keeps a console row for 45 s (`PRESENCE_CONSOLE_TTL_MS`), so a 60 s beat would show it offline for part of every minute.

## Amendment: design docs changed

This record adds hub routes the design docs do not list: `GET /v1/needs-you` with the `needs-you.changed` event, and `GET /v1/models`. [13. Console](../../design/restructure/13-console.md) describes needs-you only as a shell that fetches thread and pack routes, and says the model catalog moves to the hub Keys/settings side; [06. Contract](../../design/restructure/06-contract.md) lists neither route nor the event. The shapes here are the source until those docs are updated.
