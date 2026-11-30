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

**91 `app/api` routes:** about 50 for Thread, 14 for Memory and Work, 7 for health and updates, plus KB, graph, activity, events, devices, pair, machines, settings and speech-to-text.

**One SSE connection:** `server-events.tsx` (`/api/events`), with a revoked-token frame.

**Tangles:**
- `next.config.ts` imports `activityRedirects` from the graph.
- The needs-you shell fetches thread and pack routes.
- `sidebar.tsx` imports the work helper `workHref`.
- `use-owner-presence.tsx` posts presence.
- `kb/work/[id]` sits under the KB.

**Skipped reads, and what happens to them:**
- `src/agent/` (`models.ts`, `system-prompt.md`): moves to the wolf or hub side, or is deleted.
- `lib/` (composer draft, utils, z-layers): goes to `shared/`.
- `data/` (chats, graph, jobs): the console's runtime storage. Deleted.
- `proxy.ts` (cookie to bearer, `?pack` redirect, single-Mac): all of it goes. Its redirects move into the hash router.
- The SDK is `@wolfpack/client`: `HttpConsoleClient`, bearer auth, and `Last-Event-ID` resume.
- Missing for the browser: a `./browser` export, `pair(code)`, a token store, a revoke handler, prefs and graph helpers, and any offline layer. Browser safety of the SDK is unconfirmed.

## 2. Layout, nav and static hosting

**Layout:** `src/systems/<name>/{model, api, views, index.ts manifest}`, plus `shared/` (ui, shell, the SDK client, the SSE hub). A lint rule allows imports from `shared/` and the system's own folder only. Cross-links go through the manifest's route helpers. These are folders in `apps/console`, with no package per system yet.

**Systems:** workspace, work, pack, thread, memory, knowledge, usage, graph, activity, settings, updates.

**Data:** one SSE connection in `shared/events`, fanned out by topic. The SDK and `/v1` only.

**Nav:**
- Phone: a bottom bar of Threads, Work, Graph and More (a sheet with the rest).
- Desktop: a sidebar with one section per system.
- Needs-you is global, in the top bar.
- Updates is a banner plus a Pack sub-page.

**Plugin-shaped.** Each manifest registers routes, nav, palette entries and SSE topics. Switching a system off hides its nav and palette entries and stops its topics. Its routes still resolve. Pack, Thread, Work and Settings are required. Usage, Activity, Graph, Memory, Knowledge and Workspace can be switched off. This is a device preference, and all are on by default.

**Static.** `output: "export"`. Dynamic pages use query routes. Addresses are hash routes (`#/work/...`), with old paths redirected. Framing headers move to the host. The hub serves the build at `/`, and the desktop app bundles the same files.

## 3. Settings placement

The owner chose everything on the hub. Mind the 32 KB cap per prefs key, so use one key per concern.

- **Hub prefs (follow the owner):**
  - settings go to `console.settings`;
  - render settings (already `/v1/prefs/graph.render-settings`);
  - graph groups go to `graph.groups`;
  - graph positions, composer drafts, sidebar state and hidden systems also go to the hub.
- **Device cache:** each device keeps a cached copy for offline reads.
- **Chats and jobs:** the code is removed (threads and Usage replace them), with a one-time export.
- **Speech-to-text:** the key lives on the hub in Keys. `POST /v1/stt/token` on the hub hands out a token. The mic is hidden until the key is set.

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
- **Eight families** move: threads, turn, cards, attachments, context, work, memory, wolf.
- **Resume:** the hub keeps a ring buffer of 200 frames per live thread, keyed `<boot>:<seq>`. Past that, the client resyncs. No frames are dropped. A stalled browser is closed and resumes. 25 second ping.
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
- **Outbox:** per machine, durable, replayed in order, with an `Idempotency-Key`. It carries work updates, the Record, KB contributions and activity events. Never settings or secrets.
- **Conflicts:** stop and raise a needs-you card with both versions. No last-write-wins. This needs a per-item revision for `If-Match`.
- **Offline auth:** hub-signed device tokens, verified by machines with a cached public key, for up to 72 hours. A revoke applies offline only after the token expires.
- **Phone during an outage:** not in v1. The desktop app (bundled console plus the direct path, moved into the SDK or workerd) covers it.
- **Settings on the hub:** each device keeps a cached copy for offline reads (section 3).

**Works offline today:**
- thread runs;
- usage (the local ledger);
- KB reads (the mirror, possibly stale);
- a console on the same machine through workerd's loopback `/direct/v1` (`direct-path.ts`; a file token in the workerd folder; it switches after 2 failed health rounds). Chat, threads, streams and local wolf reads only.

**Breaks today:**
- work reads and writes (no queue found);
- presence and activity are lost;
- the phone (no token, and the hub serves the static console);
- device-token checks (the hub decides, and the session witness lives in the console server, which is being deleted).

**Retry only, no durable outbox:** KB and memory contributions (idempotent by hash, 10 second negative cache) and the Record `PATCH`.

**Gaps to build:**
- a per-machine durable outbox;
- `Idempotency-Key` (designed in the contract, not built);
- a per-item revision for `If-Match` (only a global `workRevision` exists in the hub server);
- a conflict card;
- a local work copy for `task_query`;
- the direct path moved into the SDK or workerd;
- offline device-token auth;
- an activity outbox.

**What this adds to earlier steps:**
- **Contract (step 6):** the outbox with `Idempotency-Key`, signed device tokens, and a per-item revision.
- **Work item (step 2):** a per-item revision, and a local work copy.
- **Memory (step 8):** contributions go through the outbox.
- **Activity (step 12):** the machine outbox is already planned there.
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
- the `sidebar.tsx` nav body;
- `src/agent/`, `proxy.ts` and the SDK browser entry;
- the SDK `http.ts` body;
- the hub `/v1/link` relay code, and a few thread handlers (logic or only proxy);
- which `store/` items the hub already covers;
- the direct-path code beyond its first lines.
