# SDK (`@wolfpack/client`)

Status: as built after F2 (`work-wolfpack-1Y9tNLQ`). Later features update it: F4 (server-side event filter), F12 (logs move to the channel), F16 (`./browser`), F18 (shim deleted).

`@wolfpack/client` (`packages/client`) is the one way anything reaches the hub: one typed method per `/v1` route, the `/v1` headers, typed errors and a mock client with the same interface. The design lives in the restructure docs, which are frozen:

- [06. The API contract](../design/restructure/06-contract.md): conventions (`/v1`, headers, Bearer only, error shape, pagination, `If-Match`, `Idempotency-Key`), the resource map, the event stream.
- [07. The CLI](../design/restructure/07-cli.md): SDK only, `status` and `logs` (with follow).
- [13. Console split by system](../design/restructure/13-console.md): the browser path, the deferred `./browser` entry (F16), the desktop direct path.

The wire contract is in [contract.md](contract.md) (F1b, `packages/protocol/src/v1`). Where the code deviates from the design, the reason is in `docs/architecture/decisions/`: [0001 sdk-transition-shim](decisions/0001-sdk-transition-shim.md).

## Entry points

Package exports (`package.json`): `.` (`dist/index.js`), `./mock` (`dist/mock.js`) and `./browser` (`dist/browser.js`, F16-2).

**`@wolfpack/client/browser`** (`src/browser.ts`): `createBrowserClient({ baseUrl?, store?, client?, fetch? })` returns `{ api, pair(code, label), isPaired(), signOut(), onRepair(listener) }`. `api` is a `V1Api` that reads the token from the `TokenStore` on every request. `pair` posts `{code, label, kind: "browser"}` to the public `POST /v1/pair` and stores the answer's `token`. A 401 on a request that carried the stored token clears it and fires `onRepair`. The hub signals a revoke by closing the device's event stream (no frame), so the stream's reconnect gets a 401 and ends in re-pair. Stores: `memoryTokenStore`, `storageTokenStore(localStorage)`; the default is localStorage when present, memory otherwise. The entry reaches no `node:` import; `src/browser.test.ts` walks its import graph.

**Prefs** (`src/prefs.ts`, F16-3): `client.prefs.read<T>(key)` returns `{ value, cached, asOf }`. It asks the hub (`GET /v1/prefs/:key`), refreshes the device cache and returns `cached: false`. When the hub is unreachable (no answer, timeout, 502/503/504) it returns the cached copy with `cached: true` and its as-of time, or rethrows if there is none. A 4xx is never treated as offline. `client.prefs.write(key, value)` throws `PrefsOfflineError` when the hub is unreachable (never queued) and `PrefTooLargeError` (names the key and the cap) when the serialized value is over 32 KB (`MAX_PREF_BYTES`, the same cap as the hub store in `hubd/src/prefs.ts`, which answers 400 "too large"; the SDK checks first and maps that reply, or a 413, to the same error). The cache is the async `PrefsCache` interface (`prefsCache` option); the default is localStorage when present, memory otherwise. The console's keys are in `apps/console/src/shared/prefs/keys.ts`.

| Export | File | What it is |
|---|---|---|
| `createV1Client(opts): V1Api` | `src/v1/client.ts` | The typed `/v1` client. |
| `createMachineOps`, `pickTransport` | `src/machine-ops.ts` | `status` and `logs`, which have no `/v1` route. |
| `V1ClientError`, `PreconditionFailedError`, `VersionMismatchError`, `isV1Error` | `src/v1/errors.ts` | Typed errors. |
| `HttpConsoleClient`, `MockConsoleClient`, `ConsoleClient` and its types | `src/http.ts`, `src/mock.ts`, `src/types.ts` | The legacy console client (see below). |
| `createMockV1Client` (from `@wolfpack/client/mock`) | `src/v1/mock.ts` | In-memory `V1Api` plus test levers (`failNext`, `calls`, `scriptEvents`, `resumeCursors`). |

**`createV1Client({ baseUrl, token?, client?, fetch?, requestTimeoutMs?, streamRetryBaseMs? })`.** Every method is `client.<namespace>.<verb>(args, { signal, ifMatch, idempotencyKey })`, with `args = { path?, query?, body? }`. Namespaces: `health`, `identity`, `machines`, `wolves`, `workspaces`, `work`, `threads`, `pack`, `presence`, `kb`, `contributions`, `memory`, `usage`, `events`, `settings`, `prefs`, `updates`, `attachments`. Verbs are `list`, `get`, `create`, `update`, `delete`; anything else is named for what it does (`threads.submit`, `work.approveRequest`).

`src/v1/ops.ts` is the registry: one `op(method, path)` entry per route in `V1_ROUTES`. `client.ts` builds the client from it, and the `V1Api` type is derived from it. A coverage test walks the registry against `V1_ROUTES`, so a route without a method fails. An SSE route (`threads.stream`, `events.stream`) is an `AsyncGenerator`. Request and response types come from `@wolfpack/protocol` schemas; routes whose protocol schema is an unexported `shape: "minimal"` object use placeholder types in `src/v1/wire.ts`, and `contract.test.ts` checks a sample of each against the route schema.

**Legacy client.** `HttpConsoleClient` and `MockConsoleClient` (`ConsoleClient`: `listWolves`, `submit`, `watch`, ...) predate the v1 client. The console still uses them (see Callers). They are not part of the v1 route table and nothing new should use them. They go when the console moves onto `createV1Client` (not yet scheduled; the ADR keeps them until then).

**Mock and conformance.** `createMockV1Client()` has the type `V1Api` and copies the real client's behaviour: local validation, `unavailable` (decided by the same transition table), typed errors from the same `errorFromBody`, Idempotency-Key replay on POST, If-Match checks, event resume. One suite, `src/v1/conformance.suite.ts`, runs against the real client over a fake hub (`conformance.hub.ts`) and against the mock (`conformance.test.ts`). Add a behaviour there, not to one side.

## Request core (`src/v1/request.ts`, `src/headers.ts`)

- **Headers.** `buildHeaders` is the one place they are built: `Authorization: Bearer <token>` (when a token is set), `X-Protocol-Version`, `X-Wolfpack-Client` (`name/semver`, default `wolfpack-client/<SDK_VERSION>`; a malformed `client` throws at construction). Never `X-API-Key`, with one exception: `legacyAgentHeaders` in `src/v1/transition.ts` builds it for the legacy per-host agent, which accepts nothing else. A test in `src/machine-ops.test.ts` scans the SDK sources so no other file names it.
- **Local validation.** Before sending, path params, query and body are checked with the route's schemas. A failure throws `V1ClientError` with code `invalid_local` and nothing is sent. The response is also parsed with the route schema; a mismatch is `bad_response`. An optional body (abort, skip) is `{}` when omitted.
- **Timeouts.** A non-stream request waits `requestTimeoutMs` (default 20000) for the response headers, then throws `timeout`. Streams have no request timeout. The caller's `signal` aborts either.
- **Paging.** List routes answer `{ items, next }`; pass `query: { limit?, cursor? }` (`limit` defaults to 100 on the wire). There is no auto-paging. `memory.topics` and `memory.observations` are not pages (protocol's schemas are not).
- **Streams.** `core.stream` parses SSE frames to events, remembers the last frame `id` and, when the connection drops, reconnects with `Last-Event-ID`. Backoff starts at `streamRetryBaseMs` (default 500), doubles, caps at 10 s; 8 failed attempts in a row throw the last error. Only transient errors reconnect (a non-`V1ClientError`, status 500 or more, `timeout`, `rate_limited`); a 4xx is thrown. The stream ends at `[DONE]`, on a clean close with nothing received, or when the caller aborts. A frame with an `id` and no data (keepalive) is not yielded but advances the cursor. `resync` events are yielded like any other: the caller must refetch. `lastEventId` in the args starts from a cursor.
- **Events filter.** Today's hub ignores `types` and `workspace` on `GET /v1/events`, so the shim filters each frame client-side (`eventFilter`; legacy `domain` stands in for `workspace`, and `work.*` matches `work.changed`). F4 moves this to the hub.

## Errors (`src/v1/errors.ts`)

`V1ClientError` has `code`, `message`, `details?`, `requestId?`, `status?`, `headers?` (lower-case names, `retry-after` today) and `idempotencyKey?`. Subclasses: `PreconditionFailedError` (412; `details.etag` has the current etag when the hub sends it) and `VersionMismatchError` (426; upgrade). `isV1Error(e, code?)` is the type guard.

- `retryable` is true for `rate_limited`, `machine_offline`, `machine_timeout` and `timeout`. `retryAfterSeconds` is the numeric `Retry-After`, else undefined.
- SDK-only codes, on top of the wire codes: `unavailable`, `bad_response`, `server_error` (a code the SDK does not know), `invalid_local`, `timeout`.
- `errorFromBody` is the one place a failed response becomes a typed error. A legacy body `{code, message, details}` is first mapped by `normaliseError` (codes renamed through `V1_COMPAT`, others by status). A legacy 409 `conflict` with `details.etag` is a stale If-Match and becomes `precondition_failed`; a claim conflict stays `conflict`.

**Idempotency-Key.** Every POST and the batch `PATCH /v1/work` gets a key per call (`crypto.randomUUID`, with a fallback). Until F18 the header goes only on the legacy calls that are themselves a POST or the batch PATCH: a v1 POST the shim maps to a legacy GET or PUT (`kb/match`, presence) sends none. A failed write carries the key it sent in `error.idempotencyKey`; pass it back as `{ idempotencyKey }` to retry the same logical call. The SDK never retries by itself. A v1 call that takes several legacy calls (`threads.update`) suffixes the key (`-1`, `-2`) on the later ones.

**Workspace instructions.** `workspaces.instructionsList/instructionsGet/instructionsPut/instructionsDelete/instructionsRevisions` (0119; see [instructions.md](instructions.md)). A stale `basedOnRevision` is a 409 `conflict`, not a `precondition_failed`.

**If-Match.** Optional per call: `{ ifMatch: etag }` is sent on any non-GET. It is not required at the type level: the protocol table lists `precondition_failed` per route, and a write that is a create or an unconditional edit would otherwise need an invented etag. The routes that list `precondition_failed` are every write under `/v1/work`, `PUT` and `PATCH /v1/pack`, `PATCH /v1/machines/:id`, `PATCH /v1/wolves/:name`, `PATCH /v1/workspaces/:id`, `PUT /v1/workspaces/:id/shape` and `PATCH /v1/settings`. The batch `PATCH /v1/work` also carries a per-op `if_match` in its body.

## Transition shim (`src/v1/transition.ts`)

The hub serves most of `V1_ROUTES` itself (A2, F17f); wolfd and a few hub routes still answer in the legacy `ROUTES` shapes. The shim is the only module that knows. It (a) turns a legacy list answer into `{items, next: null}`, (b) turns a legacy error body into the v1 error, (c) maps a v1 route to its legacy equivalent through the `LEGACY` table (other path, query, body or answer shape; several calls for `threads.update`). There is no longer an `unavailable` outcome in the shim: every route is served or maps to a served one. Every `V1_ROUTES` route needs a `LEGACY` entry. **The module is deleted at F18**: `resolve` becomes the identity, `fixList` and `normaliseError` go, and every `unavailable` method starts working with no SDK change.

A2 (work-wolfpack-SjKS2J2) moved these onto the hub as direct routes, so their shim entries are `"direct"`: machine keys, KB domains, contributions list, memory status and topics, work list paging (`workspace`, `limit`, `cursor`) and array create, and event filtering (the hub filters by `types` and `workspace`). Dropped from the contract and the client: `POST /v1/machines` and `DELETE /v1/machines/:id` (a machine is added or removed by `PATCH /v1/pack`), `POST /v1/attachments` and `GET /v1/attachments/:id` (use `/v1/threads/:id/attachments`), `POST /v1/kb/admin/rebuild` (use `/v1/admin/kb/rebuild/*`, decision 0003) and `PATCH /v1/settings` (hub settings are read-only). Two calls are `invalid_local`: `work.list` without `workspace` and `work.create` with an array only where the legacy route is used. The shim now holds only what F18 deletes.

Known losses (details in the ADR):

- `machines.list` is the distinct machine names in the pack inventory; `machines.keys` answers one `pubkey` entry per machine.
- `threads.answerCard` and `skipCard` answer `{ok: true}`; the legacy `started | steered | queued` ack is dropped.
- `threads.update` is several calls, not atomic. `threads.get` keeps the summary of the legacy detail.
- `work.list`: `stage`, `assignee` and `partOf` filter the answer client-side; `limit` and `cursor` are ignored (one page). The legacy `{id, item}` answer of `work.create` becomes `{item}`.
- `kb.match`: one text becomes one `{title, body}` candidate and only each match's `id` and `score` survive. `kb.activity` drops `cursor`; `memory.observations` forwards only `limit`.
- `events.stream` frames are today's legacy `HubEvent`s, not the v1 envelope.
- `V1_ROUTES` has no `doctor` route, so there is no doctor method.

## `status` and `logs` (`src/machine-ops.ts`)

Neither has a `/v1` route, so `createMachineOps({ hub?, agents?, client?, fetch?, pollMs? })` returns `status(args, {signal})` (`{ wolves: [{name, state}] }`) and `logs(args, {signal})` (an `AsyncGenerator<string>`). It is transition code and goes at F12, when logs move to the channel.

- **Routing.** `pickTransport(machine, agents)` returns `"agent"` when `agents` has an entry for the machine, else `"hub"`. The SDK picks, never the caller.
  - agent: `GET <agent>/logs/:target?lines=N` and `GET <agent>/wolves`, with `X-API-Key` from `legacyAgentHeaders`.
  - hub: the `logs.fetch` machine command (`POST /v1/machines/:id/commands`, the synchronous legacy route that answers 200, 409 or 504 with a `CommandResponse`) and `GET /v1/wolves` (filtered by `host`).
- **Same results, same errors.** Both paths return the same values and throw `V1ClientError` codes from one mapping: `not_sent_offline` becomes `machine_offline`, `timeout` becomes `machine_timeout`, `not_sent_unsupported` becomes `unavailable`, an unknown log is `not_found`. A named wolf that is not there is `not_found`. No hub and no agent for the machine is `invalid_local`.
- **Follow** is polling on both paths (the agent's SSE follow is not used). `lines` is 1 to 1000, default 200. Each poll fetches `max(lines, 200)` lines and yields only the lines after the longest overlap with the previous tail, every `pollMs` (default 1000), until the signal aborts. Limits: more new lines between two polls than the window loses the oldest; a line repeated verbatim across a poll boundary can be dropped when the whole window is identical repeats; there is no timestamp cursor (the lines are bare).

## Thread methods added by F13

On the v1 client (`threads`): `getFocus`, `setFocus` (body `{workspace?, itemId?}`) and `clearFocus` for `/v1/threads/:id/focus`, and `update` for `PATCH /v1/threads/:id`. On `ConsoleClient` and `HttpConsoleClient`: `patchThread(threadId, patch)` (`{tier, autoShip, color, closed}`), `archiveThread(threadId)`, `getSessionSizes(wolf)` (size per thread type), and `listChildren(threadId, {all?})`, which answers `SubagentSummary` (ADR 0038). `watch(threadId, opts)` keeps the opaque `<boot>:<seq>` id of the last frame and sends it on reconnect; a stale cursor yields a snapshot to `onSnapshot` (ADR 0037). The hub serves the focus routes and the cross-wolf list now ([hub-relay.md](hub-relay.md)). `watch` takes `cursor` (the `<boot>:<seq>` id); `from` (a bare seq) is deprecated.

## Browser safety and what is not built

`src/browser-safety.test.ts` proves browser safety two ways: JSON, stream and byte requests and the mock run with Node's globals removed (`process`, `Buffer`, `require`, ...), and a scan of every source the SDK entry reaches (including the `@wolfpack/protocol` root) finds no `node:` import and no Node global. The SDK reads no `package.json` (`SDK_VERSION` is a literal) and does not use `AbortSignal.any`. `src/headers.test.ts` checks that every request kind sends Bearer, `X-Protocol-Version` and `X-Wolfpack-Client`, and never `X-API-Key`.

Not built: the `./browser` entry (F16), auto-paging, automatic retries, and the v1 event envelope on `events.stream` (F4).

## Callers

On the SDK today:

- `packages/harness/src/wolfd/hub-approvals.ts`: `createV1Client().events.stream`.
- `packages/cli/src/backend/remote.ts`: remote wolf logs through `createMachineOps().logs` (agent transport).
- The console still uses the legacy `HttpConsoleClient`: `apps/console/src/server/thread/console-client.ts` (relay), `apps/console/src/server/pack/direct-path.ts` (desktop direct path) and `apps/console/src/server/pack/pack-health.ts`.

Callers still on `/v1/workapi` or direct HTTP until F18, each with its reason and owner, are in the ADR's section "Callers left on /v1/workapi or direct HTTP until F18 (F2-9)".

**A3 additions** (work-wolfpack-5eQKjRQ). `client.memory.tree({path:{name}})` and `client.memory.nodeObservations({path:{name,workId}, query:{limit}})` read the memory tree. The event stream carries `thread.child-updated`, so a thread view refetches `threads.children` on it instead of polling every 5 s. Wire shapes: [contract.md](contract.md#a3-memory-tree-and-child-events).

**Activity history page.** `client.activity.history()` returns `{ items, next }`; `getActivityHistory` on the legacy client returns the same shape. The CLI `wolfpack activity` pages on `next`. The new console's activity service reads `/v1` directly through this method.

Decisions for these sections: [0106](decisions/0106-the-hub-answers-every-error-in-the-v1-envelope-before-the-cutover.md) (errors arrive as the v1 envelope), [0107](decisions/0107-a4-close-task-tools-f9d-and-the-graduate-model-call.md) (task tools use `createV1Client`), [0108](decisions/0108-v1-route-surface-after-a2-and-strict-conformance.md) (route surface, dropped routes, strict conformance), [0109](decisions/0109-presence-on-v1-one-store-three-readers.md) (presence). The console side is in [console.md](console.md#data-layer-decisions-0105-0114).

## Thread git row (work-wolfpack-nN6Dwwj)

`threads.git({ path: { id } })` reads `GET /v1/threads/:id/git`, relayed to the wolf host like the other thread reads (`direct` in the shim). Answer: `{ branch, base?, ahead, behind, dirty, changed, head: { sha, subject } | null }`, or `{ worktree: null }` for a thread with no git workspace (a wolf outside a repo, or the folder adapter). `base` is absent on the main checkout; `changed` counts tracked and untracked files. wolfd runs async git under a 5 s timeout and caches the row for 5 s, so a refetch is cheap. There is no git event: refetch on `thread-updated` and on the end of a turn (a commit or edit by the agent happens inside a turn). The legacy `getWorkspaceStatus` (`/workspace/status`, dirty file list, last 5 commits, children) stays for the old console until F18. Thread cost is a separate read, below.

## Thread cost (work-wolfpack-nN6Dwwj)

`threads.cost({ path: { id } })` reads `GET /v1/threads/:id/cost` (relayed like the git row, `direct` in the shim). Answer, strict: `{ input, output, cacheRead, cacheWrite, calls, usd: number | null, partial, since? }`. `calls` is the number of model calls (usage rows) counted; `usd` is the sum of the rows' `costUsd` (notional on a subscription), null when no row carried one; `since` is the earliest counted row. wolfd keeps the totals in memory per thread, so a read is O(1): the first read seeds them with one async ledger scan, newest month first, capped at 64 MB (`partial: true` when older rows were left out), and each finished ingest then reads only the bytes appended since. Rows without a `thread` stamp (old `conv-<id>` rows) are not counted. Refetch when a turn ends: the totals move after the ingest that follows it (a few seconds, the ingest debounce), so refetch once on turn end and once more after that delay, or on the next `thread-updated`.

## Graduation (work-wolfpack-7RBM8p3)

`work.graduateDirect({ path: { id }, body: { contributions, via, summary?, wolf? } })` is `POST /v1/work/:id/graduate-direct` (owner only, `direct` in the shim; errors `not_ready`, `conflict`, plus the token's `request_forbidden`). The owner has already approved (a card pick, the Graduate button), so the set is sent and the item archived at once; `via` (`card`, `work` or `graph`) is where. Answer: `{ itemId, domain, sent, archived, via, approvedBy }`. A preview job ends with the event `work.graduation-updated {itemId, status: preview_ready | error}` (workspace = the item's domain): refetch `graduation.status` instead of polling. `GraduationStatus` carries `expiresAt` while a preview is stored (6 h; an expired one answers `preview_stale`); a `confirm` by a non-owner answers `graduated` with `result: { graduated: false, requestId, status: "filed" }`. Console: `useGraduateDirect()`, `useConfirmGraduation()` (typed result), `useGraduation()`; `expiresText` and `filedRequest` in the Work model. The preview event refetches through the work service's `work.items` rule ([console.md](console.md#data-layer-decisions-0105-0114)). The legacy model call in `graduate.ts` stays until F18 (0107).
