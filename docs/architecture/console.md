# Console: the static app

Status: as built by F16 (`work-wolfpack-eEk0QZ7`). Each section below says what exists; what is left for later is listed under Deferred. F17 builds the system views; F18 retires the old console.

The console is a static app, split by system, that reaches the hub only through the SDK's `./browser` entry and `/v1`. It pairs with the hub, keeps its settings in hub prefs with a device cache, holds one SSE connection fanned out by topic, uses hash routes, shows connection and "as of" state when offline, and runs in two modes: hub-served and the desktop bundle with the direct path. F16 ships an empty shell (eleven manifests, no views): it builds static, pairs and shows the banner. The old console keeps running beside it until F18.

## Design

- [SDK](sdk.md): the client the console uses. [Reliability primitives](reliability.md): event ids, `resync`, keepalive and the buffer the SSE hub resumes from.
- [Pack](pack.md#static-console-hosting): the hub side of static hosting.

## As built

### Build targets

Decision 0061. The console is one Next project with `output: "export"`: `apps/console/static-shell/` (own `next.config.ts`, `tsconfig.json`, `postcss.config.mjs`, one-page `app/`, `public/`). The old Next server console (`app/api`, `proxy.ts`, `src/core`, `src/server`, `src/store`, `src/agent`, the standalone build) was deleted in F18 (work-wolfpack-xiXM3WO); the package's `build` and `dev` scripts run `next build static-shell` and `next dev static-shell`.

- Build: `pnpm --filter @wolfpack/console build:static`, which runs `pnpm --filter "@wolfpack/console^..." build && next build static-shell`: the workspace dependencies are built first. Output `apps/console/static-shell/out/` (`index.html`, `_next/`), gitignored.
- `turbopack.root` is the repo root (the pnpm store is there).
- The export sets no framing headers; the host does (hub static hosting, below).

### Layout, manifests and the lint rule

- New code lives in `apps/console/src/shared/` (`app`, `events`, `prefs`, `sdk`, `shell`, `ui`, `manifest.ts`, `modes.ts`) and `src/systems/<name>/{model,api,views,index.ts}`. The static entry imports it by relative path, so the old layering lint never sees it. Folders only, no package per system.
- `src/shared/manifest.ts`: `defineSystem` registers routes, nav entries (`phone: "bar"` marks the phone bottom bar), palette entries, `links` (route helpers), `topics` and `consumes` (topics of other systems this one reads). `hashRoute(path, query)` builds `#/work?id=alpha`.
- The systems: workspace, work, pack, thread, messages, memory, knowledge, usage, graph, activity, settings, updates. `static-shell/systems.ts` lists them in nav order. Required (cannot be switched off): pack, thread, work, settings and updates. Updates is the one 13 does not classify (decision 0061 §5). The others are on by default; hiding is a device preference.
- Lint rule `wp/no-cross-system-import` (`packages/lint-rules/src/console/no-cross-system-import.mjs`): a file in `src/systems/<name>` may import its own folder and `src/shared/` only. It resolves relative paths and the `@/` alias, and checks `export ... from` and dynamic `import("literal")`; `require` and computed specifiers are not checked. Cross-links use the target system's `links` helpers. The entry folder may import every system.

### SDK browser entry

`@wolfpack/client/browser` (`packages/client/src/browser.ts`, `prefs.ts`). It imports no node built-in (a test walks the import graph).

- `createBrowserClient({ baseUrl?, mode?, store?, prefsCache?, client?, fetch?, ... })` returns `{ api, pair, prefs, isPaired, signOut, onRepair, onOfflineRepair }`. `api` is the typed `/v1` client; it reads the token at send time.
- `pair(code, label)` posts to the hub's `/v1/pair` (always the hub, never workerd) with `kind: "browser"`, stores the answer's `token`, and the `signedToken` when present. A bad or used code gives `unauthenticated`.
- Token store (`TokenStore`): `get/set`, `getSigned/setSigned` (the hub-signed `wpt1.` token), `clear` (both), `clearSigned`. Default `localStorage` key `wolfpack.hub-token` (signed token under `.signed`); memory when storage is blocked.
- A 401 on a request that carried the stored token drops it and fires `onRepair` (hub mode: both tokens cleared). A stale answer cannot drop a token a re-pair just stored. A revoked token shows as a 401 on the stream reconnect (the hub closes the stream; no frame).
- Direct mode (decision 0062): with `mode: { mode: "direct", baseUrl }` the client talks to `<workerd origin>/direct` and sends the signed token. A 401 there clears only the signed token and fires `onOfflineRepair`; the hub token stays valid.

### Prefs and device cache

- `client.prefs.read(key)` returns `{ value, cached, asOf }`; `write(key, value)`. Hub first. The device copy (`asOf` is the hub's last confirmation) comes back marked `cached` only when the hub is unreachable: no answer, timeout, 502, 503 or 504. Any other error surfaces. Offline with no copy throws.
- Offline writes throw `PrefsOfflineError`; nothing is queued. A value over 32 KB serialized (`MAX_PREF_BYTES`, the hub's per-key cap) throws `PrefTooLargeError` before sending.
- The hub also allows 32 keys per person and the key rule `[a-z0-9][a-z0-9._-]{0,63}`, so there is one key per concern. Console keys (`src/shared/prefs/keys.ts`): `console.settings`, `console.render-settings`, `console.graph-groups`, `console.graph-positions`, `console.composer-drafts`, `console.sidebar`, `console.hidden-systems`.
- The cache is `PrefsCache` (async). The shell passes its IndexedDB device store; the SDK default is `localStorage` under `wolfpack.prefs.`, then memory.

### SSE hub

`src/shared/events/` (`hub.ts`, `topics.ts`, `use-topic.tsx`). One connection to `GET /v1/events`, fanned out by topic.

- `enabledTopics(manifests, hiddenSystems)`: the topics of every enabled system plus every topic an enabled system `consumes` (Graph reads `pack.activity`), even when the owning system is off. Required systems are always enabled. The runtime applies it with `setAllowedTopics` from the `console.hidden-systems` pref.
- The connection asks for the `types` of topics that have a subscriber and are allowed. The query is validated client-side by `EventsQuerySchema` (`packages/protocol/src/v1/events.ts`), so `DEFAULT_TOPIC_TYPES` names v1 types or `group.*` only: `work.items` → `work.*`, `request.*`; `kb.changed` → `kb.*`; `pack.machines` → `machine.*`, `presence.changed`, `pack.revision`; `updates.status` → `update.*`. `NOT_YET_EMITTED` (`pack.activity`, `memory.observations`) have no v1 event yet: they map to nothing, are never sent in `types`, and a connection with no sendable type is not opened (an empty `types` would mean every event). `pack.activity` is the live pack map frame outside the v1 types (`wolf.state-changed` and `presence.changed` say who is online, not what a wolf does), so F11 adds its v1 event. A v1 `stream.resync` (or the legacy `resync`) calls every `onResync`. `tests/shared/events.test.ts` checks every topic combination against `EventsQuerySchema` and runs the query through the real browser client.
- Same topics after a drop: reopen from the last event id, backoff 500 ms doubling to 10 s (`retryBaseMs`, `retryMaxMs`). The SDK stream also reconnects. A `resync` from the hub calls each subscriber's `onResync`.
- Topic set changed: abort, drop the cursor, open fresh and send a synthetic `resync` (a cursor from the old type set must not replay).
- A 401 or any other non-retryable 4xx on the stream pauses the hub (no retry loop, reported through `onError`); network errors, timeouts and 5xx reopen with backoff. Only `resume()` reopens a paused hub (`auth.paired()` calls it after a pair); a new `subscribe` does not. When the topics shrink to none and grow back, the stream opens with no cursor and subscribers get a `resync`.

### Data layer (decisions 0105, 0114)

Every hub read and write in the console goes through React Query, behind one service per system. The old loaders (`use-load`, `use-action`, `load-view`) and the `snapshots.ts` store are deleted.

**`src/shared/query/`:**
- `query-client.ts`: one `QueryClient` per runtime (30 s stale time, two retries except on a 4xx besides 408 and 429, `networkMode: always`).
- `provider.tsx`: `<DataProvider>`, mounted inside `EventHubProvider`. It starts the event bridge and the persister.
- `hooks.ts`: the uniform shapes. `useServiceQuery(def)` returns `{ data, error, isLoading, isFetching, stale, updatedAt, refresh }`; `useServiceMutation` returns `{ run, busy, error }`. `loadOf(query)` folds a query into a `Load<T>` (`idle`, `loading`, `error`, `ready` with `asOf` over a stored copy) for `QueryView`.
- `event-bridge.ts`: applies each service's `events` table (below).
- `persist.ts`: the IndexedDB device copy (read-only offline). Only queries that say `meta: { persist: true }` are stored. The exact set is in 0105: Work's workspaces and live list summaries; Pack's machines, wolves and health; Knowledge's domains and recent changes; Settings' model catalog and wolf names; the needs-you list. Never stored: work items, records, bodies, graduation previews, the devices list, keys and tokens, KB search and entries, usage, updates, activity history, the graph, prompts. The buster is cache schema + protocol version + mode + hub origin + pairing id; the cache is cleared on unpair and lives 30 days. Bump `CACHE_SCHEMA` when a persisted shape changes.
- `frame-service.ts`, `frame-hooks.ts`, `needs-you-service.ts`, `needs-you-hooks.ts`: the shell's own services (thread list, presence, needs-you). They are not a system.

**A system** has `service.ts` and `hooks.ts`:
- `service.ts` exports `keys`, `queries`, `mutations` and `events`. It takes the SDK `api` and ids as parameters, imports no React and no runtime, and holds no module state.
- `hooks.ts` wraps them with `useServiceQuery` and `useServiceMutation`. Views call hooks and nothing else.
- The two-pane rule (0110): the same system can be mounted in two panes at once. So services and hooks are params-only: they never read the route or location, and both panes share the one `QueryClient`.

**Events tables.** `events` maps a hub topic to the query keys to invalidate (a burst becomes one refetch per key, debounced per service; a `stream.resync` invalidates every key a topic names). Tables today:

| Service | Topic | Refetches |
|---|---|---|
| work | `work.items` | lists, requests, the named item and its graduation (every open item when none is named); 800 ms debounce |
| thread | `thread.events` | cards on `card-pending` and `card-settled`; children on `thread.child-updated` (A3, replaces the 5 s poll); the git row on any frame naming a thread |
| frame | `thread.events`, `pack.machines` | the thread list; presence |
| needs-you | `needs-you` | the list |
| pack | `pack.machines` | machines, wolves, health |
| knowledge | `kb.changed` | commits and entries |
| graph | `graph.changed` | the map |
| updates | `updates.status` | status |

**Hooks by area** (`systems/<name>/hooks.ts` unless noted):
- Work: `useWorkspaces`, `useWorkList`, `useWorkItem`, `useMoveTargets`, `useApprovals`, `useGraduation`, `useWorkWolves`. Writes: `useUpdateWork`, `useAssignWork`, `useMoveWork`, `useHoldWork`, `useUnholdWork`, `useDecideRequest`. Graduation: `usePreviewGraduation`, `useConfirmGraduation`, `useGraduateDirect`.
- Thread: `useThreadGit` and `useThreadCost` (A3b; see [sdk.md](sdk.md#thread-git-row-work-wolfpack-nn6dwwj)), `useThreadTurnEnd(threadId, working)` (refetches when a turn ends), the paged-ask card hooks (`useCard`, `useSaveCardPage`, `useCardNote`, `useSubmitCard`, `useBindCardText`), `useComposerDeps`. Subagent children are a query on `threads.children`, refetched on `thread.child-updated` (`model/use-subagent-children.ts`). `useWolfThreads(wolf?)` is in `shared/query/frame-hooks.ts`.
- Memory: `useMemoryTree(wolf, workId?)` (`memory.tree` and `memory.nodeObservations`).
- Knowledge: `useKbDomains`, `useKbSearch`, `useKbCommits`, `useKbEntry`, `useReadingLocalCopy`.
- Needs-you: `useNeedsYou` and `useNeedsYouDecision` (`shared/query/needs-you-hooks.ts`).

**The frame.** The shell and the chat bar read data only through `shared/shell/frame-data.ts` (decision 0114): `useFrameThreads`, `useFramePresence`, `useFrameNeedsYou`, `useFrameThreadApi`, `useFrameComposerDeps`, `useFrameWolfPrefs`, `useFrameThreadActions`, `useFrameThreadGit`, `useFrameUpdates`, `useFrameUpdateNow`, `useFrameReleaseNotes`. Nothing else under `shared/shell` or `shared/chat-bar` calls the SDK client.

**`shared/app/device-store.ts`** keeps only local device state: composer drafts and the SDK prefs cache. Hub data is persisted by the query persister. A refusal (403, 5xx) shows as an error even over a stored copy; the stored copy shows only when the hub did not answer. The thread transcript stays on its live stream and out of the cache.

**Lint rules** (`pnpm lint`; all listed in [`packages/lint-rules/rules.md`](../../packages/lint-rules/rules.md)) fail when:
- outside `shared/query` and a system's `service.ts` and `hooks.ts`, a file imports React Query (`wp/boundaries`) or names `useQuery`, `useMutation`, `useInfiniteQuery`, `useQueryClient` or `queryKey` (`wp/reserved-text`);
- in a system outside `service.ts` and `hooks.ts`, a file reaches `client.api` or `useRuntime().client`, destructures `api` from the client, calls `api.<group>.<method>()` or destructures from `api` (`wp/no-client-call`), or names `useLoad` or `useAction` (`wp/reserved-text`);
- in the shell or chat bar outside `frame-data.ts`, a file reaches `client.api` or `useRuntime().client` or destructures `api` from the client (`wp/no-client-call`), or names `useLoad` or `useAction` (`wp/reserved-text`);
- a view imports its system's service, a service imports React or `shared/app/app`, or anything imports `use-load` or `use-action` (`wp/boundaries`);
- a service names `useRuntime` (`wp/reserved-text`);
- a service or hooks file names `location`, `hashRoute`, `useRoute`, `useHashQuery`, `useHashPath` or `route-seam` (`wp/reserved-text`);
- a service or hooks file has a module-level `let` or `var`, a module-level `const` that starts from a new `Map`, `Set` or `WeakMap` (also cast, with `!`, or with `set` or `add` chained on it), or default-exports one (`wp/no-module-state`);
- the thread system writes `?from=` or `&from=` in a string or template, a `from:` value in an object literal (whatever its type; the `{ from }` shorthand passes), or `.set("from", …)` or `.append("from", …)` (`wp/no-from-param`);
- the thread system imports from `src/server` or `app/` (`wp/boundaries`), or has a string or template text starting with `/api/`, including the text after a `${…}` (`wp/reserved-text`).

Test, `testing` and `__fixtures__` files are not checked. The rules read code, not comments, and follow no aliases: a client or `api` kept under another name is not seen.

### Hash router and old paths

- `shell/hash-router.ts`: `parseHash` and `resolveHash` (home, `/pair`, a manifest route, or not-found). A route resolves whether or not its system is on. Dynamic pages are query routes (`#/work?id=alpha`). No server routing is needed.
- `shell/old-paths.ts`: `OLD_PAGES` has a row for every page the old console served, plus the redirects its `proxy.ts` and `next.config.ts` made (both deleted in F18). `oldLocationTarget(pathname, search, hash)` returns the new hash address or null; the app applies it at load, so old bookmarks still land. Knowledge registers `/kb/entry`.

### Modes

Two remain (decision 0062 for the token). `src/shared/modes.ts` `detectMode`: **hub** (the static build against `/v1`) or **direct** (the desktop bundle, when workerd's origin answers a probe at runtime). The probe origin and path are settings (path default `/healthz`); outside the desktop bundle no probe is made, and a failed probe means hub mode. Direct mode passes the result to `createBrowserClient({ mode })`; workerd verifies the `wpt1.` token, so the console keeps no time window. `tests/shared/modes.test.ts` proves the shell's import graph reaches none of the retired modes.

Retired from the new path: relay, wolf-direct, hub-reads-only, mock, single-Mac and the direct-fallback overlay.

The old console's direct-fallback code, relay mode and the files F16 stopped using were deleted with the rest of the old console in F18.

### Pairing, banner, device store and service worker

`src/shared/app/` wires the static shell. `App` creates the runtime once in the browser (`runtime.ts`): the SDK browser client (mode from `detectMode`; the desktop bundle is meant to set `window.__WOLFPACK_CONSOLE__ = { desktopBundle, directOrigin }`, otherwise hub-served), the event hub (topics follow `enabledTopics(manifests, hiddenSystems pref)`), a connection store and the device store (`device-store.ts`). A boot failure shows an error with Retry (`boot-error.tsx`). The client id carries the console's semver.

- **Pair:** an unpaired browser is sent to `#/pair` (`routeGate`). The form prefills the code from `?code=` or `?token=` in the page query or the hash query, calls `client.pair(code, label)`, and shows errors. The pairing link is `<url>/#/pair?code=<c>` (`hubd pair` prints it when `HUBD_STATIC_DIR` is set); an old-style `/?code=<c>#/pair` is rewritten to it. A 401 drops the token (`onRepair`) and the pair page shows "Pair again". A refused signed token in direct mode (`onOfflineRepair`) sets `offlineRepair`: the banner shows "Pair again to use offline" with a link to `#/pair`, the pair page shows the offline variant of the message and stays reachable while paired, and a successful pair clears it and resumes the hub.
- **Banner:** `ConnectionBanner` is a quiet dot while connected, and a neutral "Not paired" dot until the browser is paired. Failed requests, a failed stream and the browser going offline give "Reconnecting"; failures lasting `unreachableAfterMs` (default 15 s) give "Unreachable since <time>". A 4xx answer (a refused token) is not a failure: the hub answered. While paired and the tab is visible, the runtime probes the hub (one prefs read) every `probeIntervalMs` (default 30 s) while connected and every `retryProbeMs` (default 5 s) while Reconnecting or Unreachable, so an outage shows even when no event stream is open and recovery shows on the first good probe. "Unreachable since" is set by a timer at the first failure plus `unreachableAfterMs`, not by the next failure; recovery cancels it.
- **Device store:** `device-store.ts` keeps `{key, value, asOf}` in IndexedDB (`idb-backend.ts`; memory when IndexedDB is missing or fails to open, memory for one call when a read or write fails). It is the SDK's prefs device cache (`snapshotPrefsCache`). `maxAgeMs` (30 days) and `maxEntries` (200) are settings. Drafts (`runtime.drafts`) are local entries, never evicted, never sent to the hub. Views no longer read snapshots: hub data comes from the query cache above. There is no write queue; views disable writes with `useWritesEnabled()`.
- **Service worker:** `static-shell/public/sw.js` caches the shell files only (network first for the page, cache first for hashed `_next/static` assets; everything else, including `/v1` and `/direct`, passes through; rules in `sw-rules.js`). It precaches the page and its assets at install. Cache size and lifetime (`serviceWorker.maxEntries`, default 100; `maxAgeDays`, default 30) are runtime-config settings passed in its URL. The cache name is versioned (`wolfpack-shell-v2`); activate deletes every other cache, so bump it when the cached shape changes. `manifest.webmanifest` has the install metadata.
- **Web Push:** the same worker shows the hub's pushes (`{v, title, body, tag}`; a fallback text for bad data, because Safari revokes the permission after a silent push) and closes an older notification with the same tag by hand, because iOS ignores `tag`. A tap focuses an open window and posts it the item's key, else opens `/#/?need=<key>`; `shared/push/push-sync.tsx` opens the item with the in-page notification's address rule, or Home when it was answered. iOS may not report a tap, so the worker records what it showed (Cache `wolfpack-push`, 50 entries) and an installed app, coming to the front, closes answered notifications and offers a waiting one that is gone. The same component posts `push/active` every 20 s while the window is focused and had input in the last 2 minutes. Settings > Notifications (`shared/query/push-service.ts`, `pushState`) is this device's switch; "on" means the hub holds the endpoint this browser has now. A browser raises no in-page needs-you notification only while push works there: on, no send error, and still holding the subscription it saved (checked each minute, on return to the front and when another tab changes it). Settings shows push as unavailable when the hub answers `not_configured`. An endpoint the hub dropped is sent once more, then replaced by a fresh subscribe; what was left to push is announced in the page when push stops working there, if raised within the last 30 minutes (a status that cannot be read counts as the last answer for 5 minutes). While any console is in use the hub holds pushes for every device, at most 15 minutes per item. `next dev` removes the worker, so push works only in a production build; there, localStorage `wolfpack.dev.pushDemo` shows each Settings state, or the missed-tap prompt (`prompt`).
- **Phone:** hub-served only; with the hub down it shows the cached shell and the stored query copy read-only (spec open question, option a).

### Hub static hosting

Decision 0064; code in hubd (`scope-policy.ts` `isStaticPublicPath` and the static host in `server.ts`).

- Off unless `HUBD_STATIC_DIR` (option `staticDir`) names the export directory. Unset: `/` stays a 401. A directory with no `index.html` refuses to start.
- Public exemption: a GET or HEAD that no protocol route owns and that is not `/v1` or under `/v1/` needs no token. Every protocol route, every `/v1` path and the work proxy keep their own rules.
- Serving: a directory serves its `index.html`, never a listing. An extension-less miss falls back to the root `index.html` only for navigations (`Accept` includes `text/html`); every other miss is 404. `..`, backslash, NUL, bad percent-encoding and symlinks out of the root are 404.
- Headers on every static response: `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`. `.html`, `/sw.js`, `/sw-rules.js` and `/manifest.webmanifest` are `no-cache`; other files `public, max-age=300`. Text files of 1 KB to 8 MB go out as brotli or gzip by `Accept-Encoding` (`Vary`, compressed once and held in memory); every file has an `ETag` and answers `If-None-Match` with 304; content-hashed files under `/_next/static/chunks/` and `media/` are `public, max-age=31536000, immutable` once unchanged for a minute (ctime); a 404 is `no-store`.
- Path handling uses only `node:path`, so it is meant to work on Linux.

### Old API routes replaced by the SDK (deleted in F18)

| Old route | SDK | Where |
|---|---|---|
| `/api/activity/stream` | `pack.activity` on the event hub (`GET /v1/events?activity=1`) | `systems/activity/api/use-live-feed.ts`, the graph live overlay |
| `/api/activity/presence` | `api.activity.presence()` | `shared/activity-feed/presence-source.ts` |
| `/api/activity/history` | `api.activity.history()` (`{items, next}`) | `systems/activity/service.ts` |
## Migration (F17)

One row per system, kept as the record of the move: every "old" path (under `apps/console/`: `app/` pages, `app/api` routes, `src/server` files) was deleted in F18. "New path" names the `/v1` routes and the SDK `api` methods (`packages/client/src/routes/ops.ts`) the view will use; "none yet: new hub route" marks a gap that needs a hub route before the view can leave `/api`.

| System | Feature/task | Old pages | Old server code | New path | Topics | Notes |
|---|---|---|---|---|---|---|
| Pack | F17a #2 | `pack/page.tsx`, `pack/[section]/page.tsx`, `pack/wolves/[...rest]/page.tsx`, `wolf/[name]/page.tsx`, `pipeline/page.tsx` | `api/pack/{machines,domains,model-options}`, `api/machines/[id]/commands`, `api/devices`, `api/wolves` (list), `api/health/{route,inventory,subscription,stream}`; `src/server/pack/{machines-api,domains-api,devices-api,keys-api,health-api,pack-health,inventory,pack-actions,subscription-api,hub-public-url}.ts` | `GET /v1/pack`, `machines.{list,get,create,update,delete,command,keys,ackKey}`, `wolves.{list,get,create,update,delete,retire,restart}`, `identity.{listTokens,revokeToken,mintPairingCode}`, `presence.get`, `health.get`. Pack health, subscription, hub public URL and inventory: none yet: new hub route | `pack.machines`, `pack.activity` | Required system. Domains become workspaces (see Workspace). Keys: the Keys section seals a key to the machine's public key in the browser (`@wolfpack/protocol/seal`) and sends `machines.command` `{kind: "key.set", args: {slot}, sealed, id}`; the value never goes in `args` or a URL, and Set is off while the machine has no public key or an unacknowledged new one. A command answers with a result: a not-sent (409) or a timeout (504) comes back as `{ok: false, code}`, shown in plain words (`shared/app/command-result.ts`). Phone, both themes, 44px targets. |
| Updates | F17a #3 | none (banner in the shell, `shared/app/update-banner.tsx`; Pack sub-page `#/pack/updates`, `systems/updates`) | old routes `api/updates`, `api/release-notes`, `api/health/{update,rollback,restart}` and `src/server/pack/{updates-api,mac-updater,updater-paths,release-notes,mac-local-probe}.ts` stay until F17c/F18 | `updates.get` (`GET /v1/updates`), `updates.notes` (`GET /v1/updates/notes`), `machines.command` `update.run` / `workerd.restart`. The Mac update runs in workerd (decision 0071). Rollback: not offered | `updates.status` | Required system. hubd emits `update.state-changed` when a machine accepts an update command. |
| Work | F17a #4 | `work/page.tsx`, `work/[id]/page.tsx` | `api/work`, `api/work/[id]`, `api/work/requests*`, `api/wolves/[name]/work*` (6 routes incl. graduation proxies); `src/server/work/approvals-api.ts` | `work.{list,get,create,update,patchBatch,delete,hold,unhold,getRecord,appendRecord,observations}`, approvals `work.{fileRequest,listRequests,approveRequest,rejectRequest}`, graduation `work.{previewGraduation,graduationStatus,graduationObservations,confirmGraduation,graduate}` | `work.items` | As built (`systems/work`): `#/work` list (workspace, kind, stage, assignee, open-only, search; tree by initiative), `?tab=approvals`, `?id=<full id>` detail (staging, hold, reassign, move, graduation preview then confirm); `links.{item,list,approvals}`; chip in `shared/ui/work-id-chip` (the caller passes `href` and the lookup `useWorkFacts`). `graduate-direct` is gone; the working document shows as plain text. Owner-only actions show the hub's refusal; a 409 reads as already settled. |
| Shell: needs-you and presence | F17a #5 | none (top bar; `components/shell/use-owner-presence.tsx`) | `api/needs-you`, `api/activity/presence`; `src/server/thread/needs-you-api.ts`, `src/server/pack/presence-api.ts` | Presence: `presence.setConsole` (`PUT /v1/presence/consoles/:id`). Needs-you: `needsYou.list` (`GET /v1/needs-you?limit&cursor`, decision 0072) | `needs-you` (shell topic: `needs-you.changed`; always allowed, see `SHELL_TOPICS`) | As built: the bell (`shared/shell/needs-you-bell.tsx`, rules in `needs-you-model.ts`) is one instance in a row the nav already has, so it costs no page height: the top of the sidebar on desktop, a bottom-bar item beside More on a phone. It opens a modal dialog in a portal (backdrop, close button, Escape, focus back to the bell): a popover beside the sidebar, or a bottom sheet above the tab bar (plain panel with `TODO(F17b sheet)`). It works whichever systems are off: a link to a hidden system is dropped (Work off: no link for approvals; Threads missing: `#/threads?id=`). Approve and reject in place. Optional OS notifications: permission is asked on a click ("Notify me"), each new waiting item (question, confirmation, hand-off, approval, conflict, loop) is announced once as `Kind: content` under `wolf · thread` (`needsYouText` in `@wolfpack/protocol`), unless the page is visible and focused; a finished reply raises none. To be notified with the console closed, turn on Settings > Notifications on that device (on iPhone or iPad, add the console to the Home Screen first). The question text can show on the lock screen. The desktop shell gets the same through its bridge. Presence (`shared/shell/presence.ts`, mounted by `shared/app/console-presence.tsx`): a per-browser id in localStorage, a debounced send on focus and visibility, a 30 s heartbeat while visible (the hub keeps a console row 45 s: `PRESENCE_CONSOLE_TTL_MS`; a 60 s beat would flap), nothing while hidden. |
| Knowledge | F17a #6 | `kb/entry/[id]/page.tsx`, `kb/work/[id]/page.tsx` | `api/kb/{entries/[id],graph,pending}`, `api/wolves/[name]/kb/*`; `src/server/kb/memory-api.ts` | `kb.{getEntry,search,listCommits,history,activity,listDomains,getDomain}`, `work.getRecord` for the work-linked page | `kb.changed` | As built (`systems/knowledge`): `#/kb` (domain picker `?domain=`, search, Recent changes; reloads on `kb.changed`) and `#/kb/entry?id=<id>` (breadcrumb, facts, body, Related, Backlinks, "Open in graph", Esc goes back). `/kb/entry/<id>` and `/kb/work/<id>` redirect through `old-paths.ts`. There is one client and no fallback code: in the desktop bundle the same calls go to workerd's `/direct/v1`, which serves the local mirror, so the pages show "Reading the local copy (read-only)" and a foreign workspace says "Not in the local copy". The system exports no write at all. Work's detail page lists the `kb-<domain>-<id>` entries it mentions (`shared/ui/kb-refs.ts`, `links.entry` from the manifests). Body markdown is a stand-in (`TODO(F17b markdown)`: paragraphs, fences, links, no headings or lists). Deferred: entry history, the viewer chrome, heading ids. `kb/pending` has no v1 equivalent yet: no UI. |
| Memory | F17a #7 | `wolf/[name]/memory/topic/[id]/page.tsx`, `prompts/page.tsx` | `api/wolves/[name]/memory*` (9 routes), `api/wolves/[name]/prompts*`, `api/hub/prompts`; `src/server/kb/memory-api.ts`, `src/server/settings/prompts-api.ts` | `memory.{status,topics,observations,settings,updateSettings,plan,consolidate,promote}`, `wolves.{listPrompts,putPrompts,resetPrompt}`. Single topic read, tree, node observations, keep-local, session topics, hub prompts: none yet: new hub route | `memory.observations` | `memory.observations` has no v1 event yet, so the view refreshes on load and on `resync`. |
| Settings | F17a #8 | `settings/page.tsx` | `api/settings*`, `api/pack/model-options`, `api/stt/token`, `api/attachment-limit`, `api/wolves/[name]/settings*`; `src/server/settings/{keys,model-catalog,settings-body,settings-overview-api,stores,wolf-settings-api}.ts`, `src/server/pack/model-options.ts` | `models.list` (`GET /v1/models`, built-in catalog, scope-policy entry), `settings.get` (read-only: the hub has no settings write, so `PATCH /v1/settings` stays unavailable), `prefs.{get,put}` for the `console.settings` pref, wolf models via `wolves.update` (the hub refuses a model outside the catalog), prompts via `wolves.{listPrompts,putPrompts,resetPrompt}`. Keys: `machines.keys` (public key, fingerprint, changed flag) and `machines.command` `key.set`, sealed in the browser | none | As built (`systems/settings`): sections Appearance, Keyboard, Models, Wolves, Prompts, Hub. Appearance and the default model are device preferences in `console.settings` (read, merge, write; never `console.render-settings`) and are refused offline. Wolf and prompt edits go to the hub with the pack or prompt etag; owner-only sections show a note on a 403. `stt/token` and `attachment-limit` belong to F17b #11. |
| Workspace | F17a #15 | none (new page) | `src/server/pack/domains-api.ts`, `api/pack/domains*` | `workspaces.{list,get,create,update,delete,putShape}` (`/v1/workspaces`) | none | Respect the role rules: create, update, delete and shape are owner only; delete is refused while a wolf subscribes. Instructions panel (0119): Pack › Domains row opens it (`systems/pack/views/instructions.tsx`, model in `systems/pack/model/instructions.ts`) with `workspaces.instructions*`: source toggle (hub or repo), edit, a changed-elsewhere state on 409, standards, history. Edits are owner only. See [instructions.md](instructions.md). |
| Thread | F17b #9, #10, #11 | `chat/new/page.tsx`, `wolf/[name]/thread/[threadId]/page.tsx` | `api/threads*`, `api/wolves/[name]/{events,frame-file}`; `src/server/thread/{console-client,events-stream,hub-events-bridge,thread-api,branch-graph,attachment-limit}.ts` | `threads.*` (list, get, create, update, submit, abort, answerCard, skipCard, children, focus, compact), `attachments.{upload,get}`, `GET /v1/threads/:id/stream`. Speech-to-text token: none yet: new hub route | none yet | Required system. Watch uses `cursor` only. Thread topics wait for F13. |
| Graph | F17b #12 | `graph/page.tsx` | `api/graph/{groups,positions,render-settings}`, `api/kb/graph`; `src/server/kb/{graph-positions,groups-api,render-settings-api}.ts` | `kb.graph`, `prefs.{get,put}` for groups, positions and render settings. Live overlay and pack graph: none yet: new hub route | none (consumes `pack.activity`) | Keeps `pack.activity` subscribed while the overlay is on, even with Pack hidden. |
| Activity | F17b #13 | `activity/page.tsx` | `api/activity/{history,stream}`; `src/server/pack/{live-activity-api,activity-history-api}.ts` | `kb.activity`, `GET /v1/events`. Activity history: none yet: new hub route | none (consumes `pack.activity`) | Switching Activity off must not break Graph. |
| Usage | F17b #14 | none (new page) | none (`src/store/{chats,jobs}` are removed, not ported) | `usage.{list,stats}` (`GET /v1/usage`, `/v1/usage/stats`) | none | No chats or jobs code is used. |

Order (13 §5): hub routes, then the SDK browser entry, then read-only views with a flag to fall back to `/api`, then the turn, then attachments and speech-to-text. The page order is Pack and Updates, Work, Knowledge, Memory, Thread, then Graph, Activity, Usage and Workspace. F17a builds Pack, Updates, Work, the shell's needs-you and presence, Knowledge, Memory, Settings and Workspace; F17b builds Thread, Graph, Activity and Usage; F17c deletes the old code (`sidebar.tsx`, `single-mac.ts`, `hub-auth.ts`, `response-cache.ts`, `proxy.ts`, the thread and graduation proxies) after one clean release. F18 deletes the rest of `app/api` and `src/server`.

## Decisions

- [0061](decisions/0061-static-console-second-build-target.md): the static console is a second Next project; eleven manifests, five required; the cross-system lint rule.
- [0062](decisions/0062-direct-path-signed-token.md): the hub-signed token replaces the 24-hour bearer window on the direct path.
- [0064](decisions/0064-hub-static-console-hosting.md): the hub serves the export at `/`.
- [0101](decisions/0101-activity-owns-its-panel-history-and-feed-and-the-graph-hosts-it-through-a-slot.md): Activity owns its panel, history and live feed; the graph hosts the panel through the `graph.overlay` / `graph.toolbar` slots; one ref-counted `pack.activity` stream. **Superseded by 0115.**
- [0115](decisions/0115-console-nav-regroup.md): console nav regroup: four sidebar entries, Knowledge graph with a docked panel, Settings tabs, hash redirects; supersedes 0101.
- [0105](decisions/0105-console-data-layer-on-react-query-with-a-service-layer.md): the data layer is React Query behind a service per system; hook shapes, the device cache and its buster, the two-pane rule, the guard tests, the transcript exclusion.
- [0106](decisions/0106-the-hub-answers-every-error-in-the-v1-envelope-before-the-cutover.md): the hub answers every error in the v1 envelope before F18.
- [0107](decisions/0107-a4-close-task-tools-f9d-and-the-graduate-model-call.md): A4 close: task tools on the SDK; the legacy graduate model call stays until F18.
- [0108](decisions/0108-v1-route-surface-after-a2-and-strict-conformance.md): the route surface after A2, strict conformance, the F12-9 deviation, the F7 numbering.
- [0109](decisions/0109-presence-on-v1-one-store-three-readers.md): presence: one store, three readers, online or offline by TTL.
- [0070](decisions/0070-what-the-new-console-takes-from-the-old-one.md): the old console's file split and the provenance rule for what the new console takes from it.
- [0071](decisions/0071-updates-through-the-hub-no-console-server-route.md): updates reach the console through the hub, not a console-server route.
- [0072](decisions/0072-needs-you-aggregate-and-model-catalog-on-the-hub.md): the needs-you aggregate on the hub (fan-out on read) and the built-in model catalog.
- [0110](decisions/0110-every-page-is-a-pane-view-in-an-ordered-pane-list-with-the-layout-in-the-hash.md): every page is a pane view; ordered pane list capped at `MAX_PANES = 2`; the layout in the hash; per-pane back stacks; push and replace rules; last layout in `localStorage`; phone shows one pane.
- [0111](decisions/0111-links-open-beside-by-the-link-target-rule-and-a-wolf-never-changes-the-layout.md): links open by the `linkTarget` rule; `show_view` is a chat card only; a wolf never changes the layout; the floating bar follows the most recently focused pane's thread.
- [0112](decisions/0112-panes-are-registered-by-route-and-width-follows-a-fixed-order.md): a route declares icon, pane size, link target and header slots; width order drag, Settings override, manifest, 50%.
- [0113](decisions/0113-one-standard-pane-header-with-slots.md): one pane header (back, icon, title; swap, full, close); status, actions and second-row slots; phone collapse.
- [0114](decisions/0114-frame-data-seam-one-thread-stream-and-one-source-per-css-token.md): frame data only through `shell/frame-data.ts`; one ref-counted session per thread; one source per CSS token.
- 0060 and 0063 are unused. No other F16 deviation from the console design decisions needed a record.

## Deferred

- **F17:** the system views; the desktop injecting `window.__WOLFPACK_CONSOLE__`; the desktop "Start local hub" action (it needs a local start endpoint that does not exist); `script-src` with build-time hashes (0064); the composer drafts pref (`console.composer-drafts`) versus the local drafts store.
- **F13:** thread topics and the thread cursor.
- **F11/F15:** the v1 events behind `pack.activity` and `memory.observations` (`pack.machines` and `updates.status` already map to emitted v1 groups); hub-side `types` filtering for these topic types.
- Verifying static hosting on a Linux host (the code uses no platform APIs; it was not run on Linux).

## Design decisions

These are the design decisions as built. Where a decision record in [decisions](decisions/) says otherwise, the record wins.

### Console

- Phone bar: Threads, Work, Graph, More.
- The hub serves the static build at `/`. The desktop app bundles the same files.
- Usage, Activity, Graph, Memory, Knowledge and Workspace can be switched off (a device preference, all on by default).
- Folders in `apps/console` plus a lint rule. No package per system yet.
- Hash routes, with old paths redirected.
- All settings on the hub, with a device cache.
- Offline console: read-only, drafts kept, no queue.
- The speech-to-text key lives on the hub. The mic is hidden until it is set.
- Resume uses a hub ring buffer of frames per live thread.
- The hub is preferred, not required.
