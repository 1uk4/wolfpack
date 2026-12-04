# 0105: The console data layer is TanStack React Query v5 behind a service layer per system

Status: accepted (work-wolfpack-WmDz34v, F17f lane B1; the owner decided on 4 Dec). Work is the reference system; B2 moves the others.

## Context

Every system loaded data with its own copy of the same pattern: `useLoad` (state, a debounced refetch on a topic, a device snapshot) and `useAction` (busy, notice, a reload callback). Each view owned a loader, so the same item shown twice meant two fetches with two states, a write refreshed only the view that made it, and offline copies lived in a second store (`snapshots.ts`). F17e puts two panes on screen at once, so the same system can be mounted twice (two KB entries side by side). The transcript of a thread is a live stream and is not part of this.

## Decision

- **One QueryClient per runtime** (`shared/data/query-client.ts`): `staleTime` 30 s, retry twice except on a 4xx (`V1ClientError.status`), no refetch on window focus. `<DataProvider>` (`shared/data/provider.tsx`) creates it, starts the device cache and the event bridge, and sits inside `EventHubProvider` in `shared/app/app.tsx`.
- **A service per system** (`systems/<name>/service.ts`), made of four tables and nothing else:
  - `keys`: a factory; every key starts with the system name (`["work", "item", id]`), so `keys.all` invalidates the system.
  - `queries`: functions of `(api, ...params)` returning `{ queryKey, queryFn, meta? }`. `queryFn` calls the SDK, which already Zod-parses answers. A looping query (paging) reads the abort signal and stops when its last view leaves.
  - `mutations`: functions of `(api)` returning `{ mutationFn, invalidate, invalidateOnError }`. SDK calls carry `If-Match`; a success invalidates the keys it changed, a stale or conflicting write (`precondition_failed`, `conflict`) invalidates the item so the screen catches up.
  - `events`: topic to `{ keys?, patch? }`. `keys` names what to invalidate; `patch` writes with `setQueryData` when the event carries the new value.
- **Hooks** (`systems/<name>/hooks.ts`) are the only thing views call. They build on two helpers in `shared/data/hooks.ts`:
  - a query hook returns `{ data, error: V1ClientError | null, isLoading, isFetching, stale, updatedAt, refresh }` (`useServiceQuery`);
  - a mutation hook returns `{ run, busy, error }` (`useServiceMutation`); `run` never rejects and resolves `{ ok, data | error }`.
  - `loadOf(query)` adapts a query to the `Load<T>` that `LoadView` draws (data wins over an error, so a stored copy stays on screen with its "as of" time while the hub is down); `useNoticed(mutation, explain?)` adds the owner-facing note.
- **Event bridge** (`shared/data/event-bridge.ts`): subscribes each service's `events` topics on the runtime's event hub, which is the one SDK stream, so it opens no connection. Events become one invalidation per key (300 ms debounce); a `resync` invalidates every key a topic names. Services are registered in `shared/data/services.ts` (added lines only).
- **Persistence** (`shared/data/persist.ts`): an IndexedDB persister over `@tanstack/query-persist-client-core` (no IDB library; the same small wrapper as `idb-backend.ts`). Only queries that say `meta: { persist: true }` are stored, so a long or private document (a work item's body and Record) never reaches the device. The buster is `v<PROTOCOL_VERSION>|<mode>|<hub origin>`: a new protocol version or another hub drops the stored cache at restore, so a schema change wipes it with no migration code. Max age 30 days. This gives read-only offline and replaces `snapshots.ts` in B2; until then both exist.
- **Two panes.** Services and hooks take parameters only. They never read the route or location, never assume one page per system, and keep no per-view state in a module. The one shared object is the QueryClient, and the key carries the id, so two item hooks in one client are two entries. `tests/systems/work-two-panes.test.tsx` mounts three item hooks in one client and checks they load, refresh and fail independently.
- **Guard tests** (`tests/shared/data-layer-guard.test.ts`):
  - `@tanstack/react-query` and the persist core are imported only by `shared/data/` and `systems/*/{service,hooks}.ts`; `useQuery`, `useMutation`, `useQueryClient` and raw `queryKey` appear nowhere else.
  - Views of a migrated system call no SDK client (`client.api`, `useRuntime().client`, `api.x.y(`) and import no old loader (`use-load`, `use-action`).
  - The not-yet-migrated list is explicit and named (`NOT_YET_MIGRATED`: graph, knowledge, pack, settings, thread, updates, usage). The test fails when a listed name is not a system, or already passes: B2 deletes each name as it migrates.
- **Thread transcript stays out of the cache.** It keeps its live stream (`systems/thread`); no thread view or turn moves in B1 or B2. Only thread lists or metadata may use the cache later, as ordinary queries.

## Consequences

- A write in one pane refreshes every pane showing the same data (shared keys), and a burst of events costs one refetch per key, not one per view.
- Work's list follows the final `/v1` page shape (`{ items, next }`, cursor). Where it relies on something PR1 (`work-wolfpack-SjKS2J2`) serves, the code says `TODO(PR1 work-wolfpack-SjKS2J2)`: server-side paging in `listAll`, and server-side event filtering in the events table.
- `Load<T>` and `LoadView` stay until B2; the `Load` type is re-exported from `shared/data/hooks.ts` so views no longer import `use-load`.
- The QueryClient keeps answers for the session (gc 5 min after the last view leaves); offline reads come from the device cache, which is only as fresh as the last persisted write.
- Tests mount views through `tests/helpers/mount-view.tsx`, which gives each mount its own client (no retries, no cache after unmount) and the event bridge, and whose `tick` waits until the client has nothing in flight.
