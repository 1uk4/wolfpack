# Step 6: The API contract

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F1, F2, F4, F5, F18. See [14-plan.md](14-plan.md).

See 13-console.md § Hub-optional: the outbox with `Idempotency-Key`, signed device tokens and a per-item revision.

Basis: the inventory of today's routes in `current-api.md`. The route code itself was not re-read for this step.

The CLI, the console and the wolves all use this one API. The same routes run in a distributed setup and in an all-local one. Only the base URL and the token differ.

## 1. Conventions

**Versioning**
- Everything is under `/v1`, except `/healthz`. The pairing route moves to `/v1/pair`.
- Headers: `X-Wolfpack-Version` and `X-Wolfpack-Client`.
- A client below the minimum version gets `426 upgrade_required`.
- Breaking changes go to `/v2`.

**Auth**
- Only `Authorization: Bearer`. `X-API-Key` is removed.
- Token scopes: owner, device, `wolf:<name>@<machine>`, `machine:<id>`.
- Workspace roles gate the work routes.
- All-local mode uses a single owner token. The auth check still runs.

**Errors.** One shape: `{error: {code, message, details?, requestId}}`.

| Status | Code |
|---|---|
| 400 | invalid_request |
| 401 | unauthenticated |
| 403 | forbidden, gate_required (carries the request id) |
| 404 | not_found |
| 409 | assignee_busy, stale_revision, conflict |
| 412 | precondition_failed |
| 422 | not_ready |
| 426 | upgrade_required |
| 429 | rate_limited |
| 503 | machine_offline |
| 504 | machine_timeout |

`holder_busy` is dropped. `assignee_busy` replaces it.

**ETag**
- The ETag is the revision, not a hash of the body. This fixes `etagOfItem`, which hashes the body only.
- Writes need `If-Match`. A mismatch returns 412.
- Collections support 304.

**Idempotency**
- An `Idempotency-Key` on every POST and on batch.
- Keys are kept 7 days. The period is an editable setting.
- The same key with a different body returns 422.

**Pagination:** `limit` plus `cursor`, returning `{items, next}`. Default 100, maximum 500.

**SSE**
- One stream: `GET /v1/events?types&workspace`, with `Last-Event-ID` resume.
- A `reset` event is sent when the client falls too far behind.
- Thread output is on `/v1/threads/:id/stream`.

**Batch PATCH `/v1/work`**
- At most 50 ops, all or nothing (the workspace decision).
- Each op carries its own `if_match`.
- A batch may mix content and field ops (step 2).

## 2. Names, resolved

Earlier steps used different names. These are the final ones:
- **Start and hold:** `PUT/DELETE /v1/work/:id/hold`. Only the assignee can start. In the CLI it is `start` and `release`. Starting moves the item to an active stage. There is no holder: the assignee is the intended wolf.
- **Graduation:** `/v1/work/:id/graduation` is a job resource with preview, confirm, status and observations. `/graduate` is dropped.
- **Record:** `/v1/work/:id/record`, singular, one stream.
- **Gone:** claim, unclaim and graduate-direct.

## 3. Resource map

H means the hub. M means a machine, reached through the hub's link.

| System | Routes | Owner | CLI |
|---|---|---|---|
| Pack | GET, PUT, PATCH /v1/pack | H | pack show, edit, apply, export |
| Machines | /v1/machines[/:id], /:id/commands, keys, /:id/key/ack | H | machine ls, add, rm, cmd, key-ack |
| Wolves | /v1/wolves[/:name] (PATCH is settings), /retire, /restart, /prompts | H. Restart and prompts go via M. | wolf ls, add, set, retire, restart, prompt |
| Workspaces | /v1/workspaces[/:id], PUT /:id/shape | H | workspace ls, show, push, set |
| Work | /v1/work[/:id], batch PATCH, /record, /hold, /graduation/*, /v1/work/requests[/:rid/approve, reject] | H | work ls, show, new, set, rm, record, start, release, graduate, requests, approve, reject |
| Threads | /v1/threads[?wolf], /:id (PATCH is settings and close), /focus, /compact, /abort, /submit, /cards/*, /stream, /children, and /v1/attachments | M (the hub resolves the machine) | thread ls, open, show, send, focus, compact, close, reopen, rm, children |
| Presence | GET /v1/presence, plus SSE | H | presence |
| KB | /v1/kb/entries/:id, /graph, /commits, /match, /activity, /domains/:d/*, admin rebuild | H | kb ... |
| Memory | /v1/contributions, /v1/wolves/:name/memory/* | H, M | memory ... |
| Usage | /v1/usage[/stats], POST /v1/usage | H | usage |
| Events | GET /v1/events | H | events tail |
| Settings | /v1/settings (pack-wide), /v1/prefs/:key, per wolf via /v1/wolves/:name | H | settings |
| Updates | GET /v1/updates, and the machine commands update and rollback | H, M | update |
| Identity | /v1/pair, /v1/tokens[/:id], /v1/tokens/pairing-codes | H | device ls, pair, revoke |

("domains" in the KB routes is the KB store only.)

## 4. Events

Envelope: `{id, type, at, workspace?, actor, data}`.

| Group | Types |
|---|---|
| work | created, updated, stage-changed, assigned, record-appended, graduation-requested, graduated, archived, deleted |
| request | created, decided |
| thread | opened, focus-changed, closed, card-raised, card-answered |
| presence | changed |
| pack and machines | pack.revision, machine.online, machine.offline, wolf.state-changed |
| workspace | shape-changed |
| kb | committed, curated |
| update | state-changed |
| usage | budget-warning |
| stream | reset |

Types are written as `<group>.<name>`, for example `work.created`.

`work.bound` and `work.unbound` are removed. Focus lives on the thread, as `thread.focus-changed {threadId, workspace, itemId}`.

Events are filtered at the server by token scope.

## 5. Distributed and all-local

- **Same routes everywhere.** Only the base URL and token differ.
- **All-local:** a hub runs in the desktop app on loopback. The direct-to-wolfd mode is retired.
- **Distributed:** the hub reaches machine routes over the `/v1/link` WebSocket (request and response frames, plus streams).
- **No paths on the wire.** Clients never get file paths. Bytes go through the link.
- **Operations that only a Mac can do,** such as reading the local data folder or running the service manager, become machine commands.
- **Thread streams:** the hub relays them and stores nothing.
- **Wolf tokens** are per wolf and machine.

## 6. The console is a static app

The browser uses the SDK with a device token and calls the hub's `/v1` directly. All 91 console `/api` route files are deleted. Every console feature must exist in `/v1` first.

## 7. Retirements

- **`/v1/workapi` and `X-API-Key`.** Today's users:
  - the wolf memory reader, the task notice, the hub approvals client;
  - the work token on remote machines' wolves;
  - the agent services and the CLI agent client.
  About 12 extension integration tests use a fixture work server. The agent work server's last live caller was not traced, so delete it after the fixture moves.
- **Console `/api` proxies:** all 91 route files.
- **The 3 work shapes** become one `/v1/work`.
- **Old routes:** claim, unclaim, graduate-direct, wolf graduate routes, `registry/*`, inventory and subscriptions.

## 8. Decisions

Settled by the owner on 2026-11-30:
1. The console becomes static, as in section 6.
2. The contract is draft settled. The defaults stand: the hub relays thread streams, idempotency keys last 7 days (editable), events are filtered by token scope, and wolf tokens are per wolf and machine.
3. Names are resolved as in section 2. Batch PATCH keeps the workspace decision of 50 ops, all or nothing.
4. `holder_busy` becomes `assignee_busy`. `work.bound` and `work.unbound` become `thread.focus-changed`.
