# Step 13: Console split by system

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F2, F4, F12, F15, F16, F17. See [14-plan.md](14-plan.md).

The console becomes a static app, split by system, that talks to the hub only through the SDK and `/v1`. This step also settles that the hub is preferred, not required (section 6).

## 1. Today

**17 pages:**
- Thread: `/`, `chat/new`, `wolf/[name]`, the thread page.
- Work: `work`, `work/[id]`.
- Memory: the memory topic page.
- Knowledge: `kb/entry`, `kb/work`.
- Graph: `graph`, with the Activity panel.
- Pack: `pack/*`.
- Settings: `settings`, `prompts`, `pipeline`.
- `pair`.
- There is no Usage, Workspace or Updates page. Updates is only shell parts.

**Folders** (`apps/console`): `components/<system>`, `src/core/<system>`, `src/store` (chats, jobs, settings, render-settings, graph-groups, graph-positions), and `src/server`, the hub relay (`console-client`, `hub-events-bridge`, `events-stream`, `relay-mode`).

**91 `app/api` routes:** `wolves/` holds 49 (24 are `threads*` routes; the rest are memory 9, work 6, settings 3, prompts 2, kb 2, events, frame-file and list), `api/work` 6, health 7, pack 5, settings 3, kb 3, graph 3, devices 3, activity 2, and one each for updates, stt, release-notes, pair, needs-you, machines, hub-url, hub, events and attachment-limit. The build is `output: "standalone"` today, with `frame-ancestors 'none'` in `next.config.ts`.

**One SSE connection:** `server-events.tsx` (`/api/events`), with a revoked-token frame.

**Tangles:**
- `next.config.ts` imports `activityRedirects` from the graph.
- The needs-you shell fetches thread and pack routes.
- `sidebar.tsx` imports the work helper `workHref`.
- `use-owner-presence.tsx` posts presence.
- `kb/work/[id]` sits under the KB.

**Skipped reads, and what happens to them:**
- `src/agent/` (`models.ts`, `system-prompt.md`) is live: `piModels` feeds `src/server/settings/model-catalog.ts` and `src/server/pack/model-options.ts`, and `tests/desktop-payload.test.ts` pins it. The model catalog moves to the hub Keys/settings side and is served through `/v1` (settled by the owner; new in F17). The rest is deleted.
- `lib/` (composer draft, utils, z-layers): goes to `shared/`.
- `data/` (chats, graph, jobs) is not in the repo. It is runtime-created by `src/store/*`. The code that creates it is deleted.
- `proxy.ts` (cookie to bearer, `?pack` redirect, single-Mac): all of it goes. Its redirects move into the hash router.
- The SDK is `@wolfpack/client`: `HttpConsoleClient`, bearer auth, and `Last-Event-ID` resume. Thread watch resumes by numeric id; only the activity and hub streams use the opaque `<boot>:<seq>` cursor.
- Missing for the browser: a `./browser` export (the package exports `.` and `./mock` only), `pair(code)`, a token store, a revoke handler, prefs and graph helpers, and any offline layer. The SDK source has no `window`, `document` or `node:` imports and uses global `fetch`, but it is not exercised in a browser. All of this is F16 work, as are the SSE hub, the hash router and the static export.
- **Console modes today:** six: relay, wolf-direct, hub-reads-only (`WOLFPACK_HUB_RELAY=0`), mock, single-Mac (`src/core/single-mac.ts`) and the direct-fallback overlay. F16 retires them. Two remain: hub-served (the static build against `/v1`) and the desktop bundle with the direct path. `wolfpack preview` and `sandbox` are CLI tooling, not console modes.
- **Blast radius for F17:** `single-mac.ts`, `hub-auth.ts` and `response-cache.ts` retire; `src/server/pack/*` and `src/server/settings/*` move or go; `apps/desktop` (it bundles the console) and `scripts/runtime-preview.mjs` (it starts the console server) need updated fates.

## 2. Layout, nav and static hosting

**Layout:** `src/systems/<name>/{model, api, views, index.ts manifest}`, plus `shared/` (ui, shell, the SDK client, the SSE hub). A lint rule allows imports from `shared/` and the system's own folder only. Cross-links go through the manifest's route helpers. These are folders in `apps/console`, with no package per system yet.

**Systems:** workspace, work, pack, thread, memory, knowledge, usage, graph, activity, settings, updates.

**Data:** one SSE connection in `shared/events`, fanned out by topic. The SDK and `/v1` only.

**Nav:**
- Phone: a bottom bar of Threads, Work, Graph and More (a sheet with the rest).
- Desktop: a sidebar with one section per system.
- Needs-you is global, in the top bar.
- Updates is a banner plus a Pack sub-page.

**Plugin-shaped.** Each manifest registers routes, nav, palette entries and SSE topics. Switching a system off hides its nav and palette entries and stops its topics. A system whose topics another system consumes (Graph's live overlay reads `pack.activity`) keeps that topic subscribed while the consumer is on. Its routes still resolve. Pack, Thread, Work and Settings are required. Usage, Activity, Graph, Memory, Knowledge and Workspace can be switched off. This is a device preference, and all are on by default.

**Static.** `output: "export"`. Dynamic pages use query routes. Addresses are hash routes (`#/work/...`), with old paths redirected. Framing headers move to the host. The hub serves the build at `/`, and the desktop app bundles the same files. **Hub static hosting is new:** the hub serves no static files today (F16 builds the export; hosting depends on F16). The same files run in both places; the direct path is detected at runtime, so the browser build is read-only offline (section 4) while the desktop bundle goes live through the direct path (section 6).

## 3. Settings placement

The owner chose everything on the hub. Mind the 32 KB cap per prefs key, so use one key per concern.

- **Hub prefs (follow the owner):**
  - settings go to `console.settings`;
  - render settings (already `/v1/prefs/graph.render-settings`);
  - graph groups go to `graph.groups`;
  - graph positions, composer drafts, sidebar state and hidden systems also go to the hub.
- **Device cache:** each device keeps a cached copy for offline reads.
- **Chats and jobs:** the code is removed (threads and Usage replace them), with a one-time export.
- **Speech-to-text:** the key lives on the hub in Keys. `POST /v1/stt/token` on the hub hands out a token. The mic is hidden until the key is set. There is no hub `stt/token` route today (the console route `app/api/stt/token` and `src/server/settings/keys.ts` do it); the hub route is new in F17.
- **Offline settings:** edits are disabled offline (section 4). Settings and secrets are never queued.

## 4. Offline (console view)

- A service worker caches the shell.
- A banner shows Connected, Reconnecting or "Unreachable since".
- The last snapshot shows read-only from IndexedDB with an "as of" time.
- Writes are disabled and drafts are kept. There is no write queue in the console (the machine outbox in section 6 is separate).
- The desktop app gets a "Start local hub" action.
- A 401 means re-pair.
- The 72 hour session witness goes away with the console server.

## 5. The Thread move

- **Today:** browser, console server, hub (relay mode), wolfd.
- **After:** browser, hub `/v1` (SSE), the `/v1/link` WebSocket, wolfd.
- **Eight families** move: threads, turn, cards, attachments, context, work, memory, wolf. The 24 old `/v1/wolves/:name/threads` routes and the console proxies for them close in F13/F17.
- **Relay today:** hubd does no thread logic. It is proxy-only: every thread path goes through `relay.handle`, which maps the wolf to its host and the live link, strips credentials, keeps no `Last-Event-ID` and no replay, and answers 503 `engine_error` when the host is offline. Only flow-control limits exist (pause 256 KiB, stall 30 s, 256 in flight).
- **Resume (new in F15):** a frame-aware relay. The hub keeps a ring buffer of 200 frames per live thread, keyed by the cursor `<boot>:<seq>`, and pings every 25 seconds. Past the ring, the client resyncs. No frames are dropped. A stalled browser is closed and resumes. This converts the relay from pass-through to parsing thread frames, and the SDK thread watch moves from numeric ids to the cursor.
- **Attachments** stream through with the size limit enforced.
- **Order:**
  1. hub routes;
  2. the SDK browser entry;
  3. read-only views (with a flag to fall back to `/api`);
  4. the turn;
  5. attachments and speech-to-text;
  6. delete the old routes after one clean release.

**Migration of the whole console:**
1. the SDK browser client, the SSE hub, and the store moved to `/v1/prefs`;
2. Pack and Updates;
3. Work;
4. Knowledge, then Memory;
5. Thread;
6. Graph, then Activity, Usage and Workspace;
7. export, then delete `app/api`, `src/server`, `proxy.ts` and `data/`.

## 6. Hub-optional

The owner's concern: too much reliance on the hub. Wolves should keep working when the hub or the link is down. This reopens the assumption that the hub is the only path.

**Decisions** (2026-11-30):
- **The hub is preferred, not required.** Wolves keep running, read local copies (the KB mirror, and a new local work copy), and queue writes. Shared things pause.
- **Outbox:** one workerd-owned queue (step 13 owns this description; step 12 only references it). It widens the existing contributions outbox (`workerd/src/outbox.ts`) rather than adding a second queue: one directory, one id scheme, order by enqueue time, a `type` field for contributions, work updates, the Record and activity records (settled by the owner). Replayed in order, with an `Idempotency-Key`. Never settings or secrets. Today it carries contributions only, written temp+fsync+rename with a 10,000 item cap.
- **Conflicts:** stop and raise a needs-you card with both versions. No last-write-wins. This needs a per-item revision for `If-Match`. **The hub raises the card on replay conflicts** (a 412 on replay), since needs-you is hub-served and the hub is back by then.
- **Offline auth:** hub-signed device tokens, verified by machines with a cached public key, for up to 72 hours. A revoke applies offline only after the token expires. Today the direct path accepts a bearer the hub accepted within 24 hours; the signed token replaces that window. The signing key and public key live in `pack.yaml` (step 3). New, F5/F12.
- **Phone during an outage:** not in v1. The desktop app (bundled console plus the direct path, moved into the SDK or workerd) covers it.
- **Hub-optional is not built today.** Only `direct-path.ts` exists. This section is a new build in F12 and F16: the outbox widening and local work copy in F12, the console side in F16.
- **Settings on the hub:** each device keeps a cached copy for offline reads (section 3).

**Works offline today:**
- thread runs;
- usage in the local ledger (no console usage route; the nearest is per-thread `getLedger` through the direct path);
- wolves read the KB mirror (`workerd/src/kb-sync.ts`); the console does not;
- a console on the same machine through workerd's loopback `/direct/v1` (`direct-path.ts`; a file token in the workerd folder; it switches after 2 failed health rounds). Chat, threads, streams and local wolf reads only, for local wolves.

So "works with the hub down" means, concretely: wolf thread runs, the same-machine console's chat and thread views, local ledger usage, and (new) read-only KB reads. Everything else breaks.

**Breaks today:**
- work reads and writes (no queue found);
- presence and activity are lost;
- the phone (no token, and the hub serves the static console);
- device-token checks (the hub decides, and the session witness lives in the console server, which is being deleted).

**Retry only today, no durable queue for these:** the Record `PATCH` (state in memory; it sends an `Idempotency-Key`). KB and memory contributions already use the durable outbox, idempotent by hash.

**Gaps to build:**
- widen the existing outbox to work updates, the Record and activity (F4, F12);
- `Idempotency-Key` is already built on work-proxy writes (`work-idempotency.ts`); the outbox reuses it;
- a per-item revision for `If-Match` (only a global `workRevision` exists in the hub server; a per-item ETag hash exists in `work-reads.ts`) (F7);
- a hub-raised conflict card on replay (F7/F12);
- a local work copy for `task_query`, written by workerd like the KB mirror, with a staleness rule and replay through the per-item revision (new, F12; owner doc is step 2);
- the direct path moved into the SDK or workerd, with `kb*` added to the direct allowlist so the offline console reads the KB mirror read-only, for local wolves' workspaces only (settled by the owner; new, depends on F12);
- offline device-token auth;
- hub static hosting (depends on F16).

**What this adds to earlier steps:**
- **Contract (step 6):** the outbox with `Idempotency-Key`, signed device tokens, and a per-item revision.
- **Work item (step 2):** a per-item revision, and a local work copy.
- **Memory (step 8):** contributions go through the outbox.
- **Activity (step 12):** activity records are one item type in this outbox.
- **Pack (step 3):** the hub's token-signing key and its public key for machines.

## 7. Decisions

Settled by the owner on 2026-11-30:
1. Phone bar: Threads, Work, Graph, More.
2. The hub serves the static build at `/`. The desktop app bundles the same files.
3. Usage, Activity, Graph, Memory, Knowledge and Workspace can be switched off (a device preference, all on by default).
4. Folders in `apps/console` plus a lint rule. No package per system yet.
5. Hash routes, with old paths redirected.
6. All settings on the hub, with a device cache.
7. Offline console: read-only, drafts kept, no queue.
8. Chats and jobs code is removed, with a one-time export.
9. The speech-to-text key lives on the hub. The mic is hidden until it is set.
10. Resume uses a hub ring buffer of 200 frames per live thread.
11. The hub is preferred, not required (section 6).

## 8. Unread

Check these at build time:
- `sidebar.tsx` (1233 lines): the nav is not separable from needs-you, pack health, update notice, work reader, chat bar and palette; F17 splits it.

## Verified against code

Date: 2026-12-01. Report: `verify/13.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- Section 1 fixed: route counts, standalone build, `data/` runtime-created, `src/agent/` live (catalog moves to the hub via `/v1`), the six console modes (retired in F16), SDK exports, resume cursor facts. Blast radius named for F17.
- Hub-optional marked not built; "works with the hub down" stated concretely. The offline console reads the KB mirror through the direct path (`kb*` joins the allowlist, new, depends F12). `Idempotency-Key` is built; the "10 second negative cache" claim removed.
- Outbox: one widened workerd-owned queue (13 owns it; 12 references it). Hub raises the conflict card on replay.
- Relay: proxy-only today; the frame-aware relay, 200-frame ring, `<boot>:<seq>` cursor and 25 second ping are new in F15. Hub `stt/token` and hub static hosting are new (F17, F16).

Open for the build:
- Local work copy: writer, staleness rule and interaction with `If-Match` on replay (F12, F7).
- Reconcile the 24 hour direct-path window with the 72 hour signed token and the revoke lag (F5, F12).
- Whether the phone is the hub-served build only during an outage (it has no direct path) (F16).
- Link frame shape and the ordering rule across lanes in the outbox (F4, F15).
- `apps/desktop` and `runtime-preview.mjs` fate; retiring `single-mac.ts`, `hub-auth.ts`, `response-cache.ts` (F17).
- Tests that pin today: `proxy.test.ts`, `direct-path.test.ts`, `hub-events-bridge.test.ts`, the redirect tests, `desktop-payload.test.ts`, `model-catalog.test.ts`, `memory-api.test.ts`, `client/src/http.test.ts` (F16, F17).
