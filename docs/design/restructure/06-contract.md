# Step 6: The API contract

**Status:** draft settled. Design only. Nothing here is built.
**Tracking item:** `work-wolfpack-rlm4JsZ`
**Builds in:** F1b, F1c, F2, F4, F5, F18. See [14-plan.md](14-plan.md).

See 13-console.md § Hub-optional: the outbox with `Idempotency-Key`, signed device tokens and a per-item revision.

Basis: the inventory of today's routes in `current-api.md`. The route code was checked in the verify pass (`verify/06.md`); "today" notes below come from it.

The CLI, the console and the wolves all use this one API. The same routes run in a distributed setup and in an all-local one. Only the base URL and the token differ.

## 1. Conventions

**Versioning**
- Everything is under `/v1`, except `/healthz`. The pairing route moves to `/v1/pair`.
- Headers: `X-Protocol-Version` (kept: it is today's name, `routes.ts:74`) and a new `X-Wolfpack-Client`.
- A client whose version does not match gets `426 version_mismatch` (today's code and status, kept). Today an absent header is accepted and there is no minimum-version rule; the minimum is a new hub setting in F1b (owner decision: keep the names).
- `LINK_PROTOCOL_VERSION` (`protocol/src/link.ts`) is a separate version for the machine link. It stays and is checked in the link hello.
- Breaking changes go to `/v2`.

**Auth**
- Only `Authorization: Bearer`. `X-API-Key` is removed. Today `/v1` already rejects it; only `/v1/workapi` accepts it, and that route goes in F18 (callers in section 7).
- Token scopes: owner, device, `wolf:<name>@<machine>`, `machine:<id>`. New in F5. Today the kinds are `worker|console|browser` plus an owner flag, and a worker token is bound to a host and acts for any wolf on it. Host-scoped worker tokens stay accepted until F18, so machines re-pair one at a time.
- Tokens are signed by a key held in `pack.yaml` (see `03-pack.md` §2); machines cache its public key.
- Roles gate the work routes. Roles are defined once, in `03-pack.md` §1 (per-wolf map in `pack.yaml`). `workspace.yaml` carries only a derived copy.
- Auth-exempt: `/healthz` and `/v1/pair` (with pairing-code redemption). Everything else under `/v1` runs the auth check.
- All-local mode uses a single owner token. The auth check still runs.

**Errors.** One shape: `{error: {code, message, details?, requestId}}`.

| Status | Code |
|---|---|
| 400 | invalid_request |
| 401 | unauthenticated (today `unauthorized`; renamed at cutover) |
| 403 | forbidden, gate_required (carries the request id) |
| 404 | not_found |
| 409 | assignee_busy, conflict |
| 412 | precondition_failed |
| 422 | not_ready (today 409), idempotency_mismatch |
| 426 | version_mismatch |
| 429 | rate_limited |
| 503 | machine_offline |
| 504 | machine_timeout |

`holder_busy` is dropped (it never existed in code; today's claim conflict is a plain 409). `assignee_busy` is new. `stale_revision` is dropped: a stale `If-Match` is 412, unless the outbox replay (13) shows it needs its own code. Today's `ERROR_HTTP_STATUS` has more 409 codes (`busy`, `thread_closed`, `preview_stale`) that stay. `/v1/workapi` uses a different `{error}` body until F18. The code and status changes go in the F1b compat table.

**ETag**
- The ETag is the revision, not a hash of the body. This fixes `etagOfItem`, which hashes the body only.
- Writes need `If-Match`. A mismatch returns 412 `precondition_failed` at cutover. Today it is 409 `conflict` with `details.etag` (`work-reads.ts`); the 409 drops at cutover (owner decision; no alias window).
- The per-item `revision` (02 §1) is the `If-Match` value.
- Single resources support 304. A collection has no single revision, so a list ETag is a hash of its page (rule fixed in F1b).

**Idempotency**
- An `Idempotency-Key` on every POST and on batch.
- Keys are kept 7 days. The period is an editable setting.
- The same key with a different body returns 422 `idempotency_mismatch`. New in F4: today the store (per token, 7 days, work-proxy writes only) returns the first answer with no body hash, and `hubd export` skips it. F4 generalises that store and adds the body hash, the editable period and export.

**Pagination:** `limit` plus `cursor`, returning `{items, next}`. Default 100, maximum 500. New in F1b: no hub list route paginates today.

**SSE**
- One stream: `GET /v1/events?types&workspace`, with `Last-Event-ID` resume. Resume and the 1000-event replay buffer exist today; the `types` and `workspace` filters are new in F4.
- A `resync` event is sent when the client falls too far behind or has a stale cursor (today's name, kept).
- Thread output is on `/v1/threads/:id/stream`. Resume there is the machine's job (wolfd and workerd honour `Last-Event-ID` today); the hub passes the header through.

**Batch PATCH `/v1/work`**
- At most 50 ops, all or nothing (the workspace decision).
- Each op carries its own `if_match`. New shape in F1b/F7: today it is `PATCH /v1/work/:id` with `{ops}` on one item and `If-Match` as a request header.
- A batch may mix content and field ops (step 2).

## 2. Names, resolved

Earlier steps used different names. These are the final ones:
- **Start and hold:** `PUT/DELETE /v1/work/:id/hold`. Only the assignee can start. In the CLI it is `start` and `release`. Starting moves the item to an active stage. There is no holder and no `boundBy`: the assignee is the intended wolf (owner decision, `02-work-item.md` §9.1). Today's `claimItem` assigns the claimant without the assign gate; F7 replaces it, so `/hold` is a behaviour change, not a rename.
- **Graduation:** `/v1/work/:id/graduation` is a job resource with preview, confirm, status and observations. `/graduate` is dropped.
- **Record:** `/v1/work/:id/record`, singular, one stream.
- **Gone:** claim, unclaim and graduate-direct.

## 3. Resource map

H means the hub. M means a machine, reached through the hub's link.

| System | Routes | Owner | CLI |
|---|---|---|---|
| Pack | GET, PUT, PATCH /v1/pack (new in F5; today `/v1/registry/*`) | H | pack show, edit, apply, export |
| Machines | /v1/machines[/:id], /:id/commands, keys, /:id/key/ack | H | machine ls, add, rm, cmd, key-ack |
| Wolves | /v1/wolves[/:name] (PATCH is settings), /retire, /restart, /prompts | H. Restart and prompts go via M. | wolf ls, add, set, retire, restart, prompt |
| Workspaces | /v1/workspaces[/:id], PUT /:id/shape | H | workspace ls, show, push, set |
| Work | /v1/work[/:id], batch PATCH, /record, /hold, /graduation/*, /v1/work/requests[/:rid/approve, reject] | H | work ls, show, new, set, rm, record, start, release, graduate, requests, approve, reject |
| Threads | /v1/threads[?wolf], /:id (PATCH is settings and close), /focus, /compact, /abort, /submit, /cards/*, /stream, /children, and /v1/attachments | M (the hub resolves the machine) | thread ls, open, show, send, focus, compact, close, reopen, rm, children |
| Presence | GET /v1/presence, plus SSE, and PUT /v1/presence/consoles/:id (new in F5; today `GET /v1/activity/presence`) | H | presence |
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
| stream | resync |

Types are written as `<group>.<name>`, for example `work.created`.

`work.bound` and `work.unbound` are removed. Focus lives on the thread, as `thread.focus-changed {threadId, workspace, itemId}`.

Events are filtered at the server by token scope. The per-scope rule is written in F4: wolves also receive presence and pack events for other machines. Today's wire event `work.changed` is replaced by the typed `work.*` events; ledger events `work.bound` and `work.unbound` are ignored by the fold (`02-work-item.md` §5).

## 5. Distributed and all-local

- **Same routes everywhere.** Only the base URL and token differ.
- **All-local:** a hub runs in the desktop app on loopback. The direct-to-wolfd mode is retired.
- **Distributed:** the hub reaches machine routes over the `/v1/link` WebSocket (request and response frames, plus streams).
- **No paths on the wire.** Clients never get file paths. Bytes go through the link.
- **Operations that only a Mac can do,** such as reading the local data folder or running the service manager, become machine commands.
- **Thread streams:** the hub relays them and stores nothing; resume is the machine's job (section 1).
- **Outbox:** offline writes replay from one widened outbox (contributions, work, Record, activity). It is owned by workerd (`13-console.md`); this contract only fixes the `Idempotency-Key` and `If-Match` it sends.
- **Wolf tokens** are per wolf and machine.

## 6. The console is a static app

The browser uses the SDK with a device token and calls the hub's `/v1` directly. All 91 console `/api` route files are deleted. Every console feature must exist in `/v1` first.

## 7. Retirements

- **`/v1/workapi` and `X-API-Key`.** Today's users:
  - the wolf memory reader, the task notice, the hub approvals client;
  - the work token on remote machines' wolves;
  - the agent services and the CLI agent client.
  About 12 extension integration tests use a fixture work server. `@wolfpack/work-server` is not dead: `packages/agent` and `packages/harness` depend on it, and agent ships a `wolfpack-work-server` bin. Owner decision: delete `@wolfpack/work-server` and `packages/agent` in F18, after the extension test fixture moves (first confirm no machine still runs the bin).
  Today's callers also include the CLI `pr`, `work-doctor` and `work-backfill` commands, the kb librarian work-links and the memory crawl hub code.
- **Console `/api` proxies:** all 91 route files.
- **The 3 work shapes** become one `/v1/work`.
- **Old routes:** claim, unclaim, graduate-direct, wolf graduate routes, `registry/*`, inventory and subscriptions.

## 8. Decisions

Settled by the owner on 2026-11-30:
1. The console becomes static, as in section 6.
2. The contract is draft settled. The defaults stand: the hub relays thread streams, idempotency keys last 7 days (editable), events are filtered by token scope, and wolf tokens are per wolf and machine.
3. Names are resolved as in section 2. Batch PATCH keeps the workspace decision of 50 ops, all or nothing.
4. `holder_busy` becomes `assignee_busy`. `work.bound` and `work.unbound` become `thread.focus-changed`.

## Verified against code

Date: 2026-12-01. Report: `verify/06.md`. Fold-in: work-wolfpack-RdH8wNG.

What changed in this fold-in:
- If-Match mismatch is 412 at cutover, with a note that 409 is today's code; `stale_revision` dropped; `holder_busy` note corrected.
- Kept today's names: `X-Protocol-Version`, `version_mismatch` (426) and SSE `resync`. `X-Wolfpack-Client` marked new.
- Marked as new (F1b, F4, F5): pagination, SSE filters, per-wolf tokens, body-hash idempotency (`idempotency_mismatch`), cross-item batch PATCH, `/v1/pack`, `/v1/presence`.
- `/hold` tied to 02's settled decision (no `boundBy`; `claimItem` replaced in F7).
- `work-server` is live and deleted with `packages/agent` in F18; host-scoped worker tokens accepted until F18; token-signing key in `pack.yaml`; outbox referenced as workerd-owned.
- Builds-in lines updated to split features.

Open for the build:
- Which scope the phone console carries (device or owner), so the owner can approve from a phone (F5).
- Per-scope event filter rule and the list-ETag rule (F4, F1b).
- Link frame shape, `machine_timeout` and stream multiplexing over `/v1/link` (F12, F15).
- Whether the outbox replay needs a code besides 412 (F4).
- Minimum-version setting and `X-Wolfpack-Client` parse rule (F1b).
- `deploy-release.sh` probe of `/healthz` and the `work.bound` ledger compat (F18).
