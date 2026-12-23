# Contract

Status: as built after F1b (`work-wolfpack-0eXKunq`). F1c (events payloads), F3, F5, F7 and F18 (hub cutover) update it.

This page describes how the `/v1` wire contract is defined in code. `V1_ROUTES` (`packages/protocol/src/v1/routes.ts`) is the only route table: the old `ROUTES` table, `matchRoute` and `buildPath` were deleted in F18. The routes carried over from it are `loose(...)` entries there (top-level schemas not strict yet, wide error set). `ERROR_HTTP_STATUS` (`schemas.ts`) still maps the flat error codes. The design is frozen:


Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md` (see Decisions below).

## Module map

`packages/protocol/src/v1/` (all re-exported from `v1/index.ts`; pure, no node imports):

| File | Holds |
|---|---|
| `errors.ts` | `V1_ERROR_STATUS`, `V1ErrorEnvelopeSchema`, `v1ErrorEnvelope`, `v1ErrorEnvelopeOf`, `CLI_EXIT`, `cliExitCode` |
| `headers.ts` | `checkVersionGate`, `parseClientHeader`, `parseBearer`, `isAuthExempt`, semver helpers |
| `pagination.ts` | `PageQuerySchema`, `pageSchema`, `collectionEtag`, `ifNoneMatchHits` |
| `batch.ts` | batch PATCH shapes and `checkBatchPreconditions` |
| `events.ts` | `V1EventSchema`, `EventsQuerySchema`, `matchesEventFilter`, `EVENT_SCOPE_ALLOW`, `eventVisibleToScope` |
| `permissions.ts` | `WORK_PERMISSIONS`, `WORK_ROUTE_PERMISSIONS`, `mayPerform`, `PHONE_CONSOLE_SCOPE` |
| `routes.ts` | `V1_ROUTES`, `findV1Route`, `routeErrorStatuses` |
| `idempotency.ts`, `revision.ts`, `outbox.ts`, `token-claims.ts` | reliability shapes (F1c); see [reliability.md](reliability.md) |

`contract/conformance.ts` is the harness (below). Hub, SDK and CLI must import these; a second copy of a status table or route list is a bug.

## Error envelope and code table

Body: `{ "error": { "code", "message", "details"?, "requestId" } }`, strict. 18 codes:

| Status | Codes |
|---|---|
| 400 | `invalid_request` |
| 401 | `unauthenticated` |
| 403 | `forbidden`, `gate_required` |
| 404 | `not_found` |
| 409 | `assignee_busy`, `conflict`, `busy`, `thread_closed`, `preview_stale` |
| 412 | `precondition_failed` |
| 428 | `precondition_required` (a pack write without `If-Match`; F5-4) |
| 422 | `not_ready`, `idempotency_mismatch` |
| 426 | `version_mismatch` |
| 429 | `rate_limited` |
| 503 / 504 | `machine_offline` / `machine_timeout` |

What the F18 cutover changed from the pre-v1 hub (no alias window; daemons send only v1 codes now):

| Old | New | Note |
|---|---|---|
| `unauthorized` 401 | `unauthenticated` | renamed |
| `not_ready` 409 | `not_ready` 422 | status change |
| `conflict` on If-Match mismatch (`details.etag`) | `precondition_failed` 412 | a claim conflict stays 409 `conflict` |
| `stale_revision` | dropped | a stale If-Match is 412 |
| `X-API-Key` header | removed | Bearer only; `/v1/workapi` is deleted (F7-11) |
| `holder_busy` | `assignee_busy` | never existed in code |

## CLI exit mapping

`cliExitCode(code)`: ok 0, other 1, usage 2, `not_found` 3, `unauthenticated`/`forbidden` 4, `conflict`/`precondition_failed`/`assignee_busy` 5, `not_ready` 6, `gate_required` 7, `machine_offline` 8, `version_mismatch` 9. Every other code is 1.

## Headers and version gate

`checkVersionGate({ protocolVersion, client, minClientVersion })`, in this order:

1. `X-Protocol-Version`: a single integer. Absent is accepted. Not an integer is 400; a different integer is 426 `version_mismatch`.
2. `X-Wolfpack-Client`: `name/semver`, optional. Absent is accepted. Malformed is 400 `invalid_request` (06 sets no other code).
3. A client semver below the hub's `minClientVersion` setting is 426 `version_mismatch` with `details.minClientVersion`. Unset means no floor.

Auth is `Authorization: Bearer` only (`parseBearer`). `/healthz` and `/v1/pair` are auth-exempt (`isAuthExempt`).

## Pagination and list ETag

List routes take `PageQuerySchema` (`limit` default 100, max 500, `cursor`) and return `{ items, next }`. `collectionEtag(page)` is an FNV-1a 64-bit hash of the stable-stringified page. It is a change detector, not a security hash. `ifNoneMatchHits(header, etag)` handles `*`, comma lists and the weak `W/` prefix; a hit is a 304.

## Batch PATCH

`PATCH /v1/work`: 1 to 50 ops, each a `PatchWorkOp` plus its item `id` and `if_match`. All or nothing: `checkBatchPreconditions` returns the first failing op in request order, and the batch fails with 412 `precondition_failed` (`details`: `index`, `id`, current `etag`) or 404 `not_found` for a missing item. Nothing is applied on failure. The hub applies it in F7.

## Workspace instructions

Five routes under `/v1/workspaces/:id/instructions` (list, get, put, delete, revisions) join `V1_ROUTES`. A stale `basedOnRevision` on PUT or DELETE is 409 `conflict`; over 64 KB is 400. Event `workspace.instructions-changed {workspace, name, revision}`. `GET /v1/workspaces/:id/branches` (the branch tree, relayed to a wolf) is a wolfd route. See [instructions.md](instructions.md).

## Events

`V1EventSchema` is a discriminated union on `type` (envelope: id, type, ts, actor, workspace, data). `EventsQuerySchema` filters by type or group and workspace (`matchesEventFilter`). Per-scope rule: `EVENT_SCOPE_ALLOW` lists which type groups each scope (`owner`, `device`, `wolf`, `machine`) may see; `eventVisibleToScope` applies it.

## Permissions

`WORK_PERMISSIONS` names each permission and its grant; `WORK_ROUTE_PERMISSIONS` maps `METHOD /path` to one (copied onto `V1Route.permission`). `mayPerform(permission, { isOwner, isAssignee, scoped })` decides: owner gates, and hold is assignee-only.

## Route table

`V1_ROUTES`: one entry per method and path (the only route table), following the 06 resource map. Each has `params`, optional `query`, `body`, `response` (null for SSE), `errors` (derived from the shape: auth, version gate, body, `:id`, extras), `permission`, and `shape`:

- `existing`: built from a schema already in protocol, made strict at the top level only. Nested objects keep their own strictness.
- `minimal`: no schema existed; a minimal strict one is defined in `routes.ts`, with the owner of the real shape named in `note`.

No route accepts unknown fields. F3 maintenance routes go in at the marked extension point at the end of the table.

## Conformance harness

`contract/conformance.ts`, exported from `@wolfpack/protocol/testing`:

- `runConformance({ baseUrl, fetch?, headers?, mode?, routes?, probeMutating?, undeclaredProbes? })` returns one verdict per route (`ok`, `pending`, `skipped`, `fail`).
- `runConformanceSuite(baseUrl, { headers, mode })` registers it as a vitest test. The hub runs it in `packages/hubd/src/server/hubd-contract.test.ts`:
  `wolfpack run test -- run packages/hubd/src/server/hubd-contract.test.ts`.
- Unit tests against a fake fetch: `wolfpack run test -- run packages/protocol/src/testing/contract/conformance.test.ts`.

It probes without changing data: GET routes with a placeholder id; write routes with a body get one unknown field (must be 400); write routes without a body are skipped unless `probeMutating`; SSE routes are skipped. Checks: served status, error envelope strict with a declared code and the code's status, 2xx body strict-parsed with the route's response schema, unknown request fields rejected. A hub cannot list its routes, so "no undeclared route" is a probe of `undeclaredProbes` (default `GET /v1/__conformance_undeclared`, must be 404).

Modes: `strict` fails every deviation, an unserved route included. `transition` (today) reports as `pending` only a route that is not served (404) or that answers in the legacy shape (an error body that is not a v1 envelope, a 2xx body missing the response schema's keys). A route that answers in the v1 shape but wrongly (a valid v1 envelope with the wrong status or an undeclared code, a body with an unknown field or a wrong type, an unknown request field accepted) fails in both modes, as does a served undeclared route. The hub test (`hubd-contract.test.ts`) runs `strict` on every route (the NOT_YET_STRICT list is gone, A2). A body is judged before the relay (an unknown field is 400, not 503) and before the If-Match check (400 before 428). (The envelope itself moved from F18 to F17f: see [decision 0106](decisions/0106-the-hub-answers-every-error-in-the-v1-envelope-before-the-cutover.md)).

Fixtures: a 404 for the placeholder id on a `:param` route cannot tell a missing route from a missing item. Pass `fixtures` (`{ "GET /v1/threads/:id": "<real id>" }`, the id replaces every param of that route). Without one, that 404 is `pending` in transition and `fail` ("add a fixture id") in strict; with one, a v1 `not_found` fails because the fixture id does not exist.

Batch PATCH: the v1 batch op enforces exactly one field per op (`op`, `lines` and `group` of a `recordAppend` count together as one) and rejects two ops on the same `id`.

## Open

- `PHONE_CONSOLE_SCOPE` is `undefined` until F5 decides the phone console's scope.
- F3 maintenance routes (export, import, rebuild status, health, ledger) are not in the table yet. Names and scope are decided in [0003](decisions/0003-hub-maintenance-routes.md); they join the table in F3-10.
- Settled in F1c and amended by decisions/0002-etag-epoch.md: `if_match` is the item ETag `<epoch>.<revision>` or `*` (parsed by `parseIfMatch`); no body-hash form.
- `POST /v1/activity` is in the route table; the outbox activity item pins that literal path (`ACTIVITY_OUTBOX_PATH`). F11 rewrites the handler (append before publish, dedupe on the record id); see [graph-activity.md](graph-activity.md).
- Settled in F1c: `Idempotency-Key` on batch PATCH is the same header as on POST (`IDEMPOTENCY_HEADER`, `idempotency.ts`). In the hub (F4) it goes through the same `once()` as every other work write.
- The hub keeps 409 `conflict` for a stale `If-Match` until F18 (412 then) and accepts the legacy body-hash form until F18 (see [reliability.md](reliability.md)).
- `PatchWorkOpSchema` documents exactly one field per op but does not enforce it (an empty or multi-field op parses). The v1 batch op enforces it; the single-item PATCH should in F7.
- Nested-schema strictness is tightened route by route in F18.
- Event payloads (`data`) are owned by F1c (not done in the reliability-shapes task; still open).
- `EVENT_SCOPE_ALLOW` rows for `wolf` and `machine` need owner review.
- Duplicate status tables: the old console's copies (`devices-api.ts`, `prompts-api.ts`) and `packages/hubd/src/work-proxy.ts` are deleted; `ERROR_HTTP_STATUS` in `schemas.ts` is the table left, and F18-5 removes what the hub still duplicates.

### A3 memory tree and child events

(work-wolfpack-5eQKjRQ) `GET /v1/wolves/:name/memory/tree` and `GET /v1/wolves/:name/memory/tree/:workId` (query `limit`) are V1 routes, relayed to the wolf host like the other memory reads; console and browser tokens only (a worker token gets 403). SDK: `memory.tree`, `memory.nodeObservations`. Event `thread.child-updated` `{threadId, childId, change: "spawned"|"finished"}` fires when a subagent starts or ends (from the persisted `subagent-spawned` and `subagent-finished` activity records); refetch `GET /v1/threads/:id/children`. The pack graph (`GET /v1/graph`, `graph.changed`) and activity (`GET /v1/activity/presence`, `GET /v1/activity/history`, `activity.recorded`) were already V1 routes; the history page moved to `{items, next}` (see below).

**Activity history is a page.** `GET /v1/activity/history` answers `{items, next}` (`next` is null on the last page; pass it back as `cursor`), replacing `{rows, nextCursor}`. B3 kept a legacy proxy `GET /api/activity/history` (the page mapped back to `{rows, nextCursor}`) for the old console; it went with that console in F18. The console's activity service reads `/v1/activity/history` directly.

## Thread git row (A3b)

`GET /v1/threads/:id/git` (scope as the other thread reads, machine errors): `ThreadGitSchema`, strict. Either `{ worktree: null }` or `{ branch, base?, ahead, behind, dirty, changed, head: { sha, subject } | null }`. See sdk.md "Thread git row" for the refetch rule.

`GET /v1/threads/:id/cost`: `ThreadCostSchema`, strict, `{ input, output, cacheRead, cacheWrite, calls, usd | null, partial, since? }`. See sdk.md "Thread cost".

## Graduation (work-wolfpack-7RBM8p3)

`POST /v1/work/:id/graduate-direct` (permission `work.graduate`, owner): body `DirectGraduateBodySchema`, response `DirectGraduateResponseSchema`, in `V1_ROUTES` and checked by strict conformance. Event `work.graduation-updated`, data `{ itemId, status: "preview_ready" | "error" }`, strict, in the `work` group (owner, device and wolf scopes see it); emitted by hubd once per graduation preview job when it stores its preview or its error. See sdk.md "Graduation".

## Decisions

- [0106](decisions/0106-the-hub-answers-every-error-in-the-v1-envelope-before-the-cutover.md): the error envelope on every hub answer, ahead of F18.
- [0107](decisions/0107-a4-close-task-tools-f9d-and-the-graduate-model-call.md): A4 close; the graduate model call stays until F7-11/F18.
- [0108](decisions/0108-v1-route-surface-after-a2-and-strict-conformance.md): route surface after A2, strict conformance, F12-9, F7 numbering.
- [0109](decisions/0109-presence-on-v1-one-store-three-readers.md): presence.

## Design decisions

Settled by the owner during the restructure design; they hold unless a decision record above says otherwise.

### Contract

1. The console becomes static, as in section 6.
2. The contract is draft settled. The defaults stand: the hub relays thread streams, idempotency keys last 7 days (editable), events are filtered by token scope, and wolf tokens are per wolf and machine.
3. Names are resolved as in section 2. Batch PATCH keeps the workspace decision of 50 ops, all or nothing.
4. `holder_busy` becomes `assignee_busy`. `work.bound` and `work.unbound` become `thread.focus-changed`.
