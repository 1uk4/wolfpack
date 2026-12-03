# Reliability primitives

Status: as built after F4 (`work-wolfpack-9sgAYMI`). The wire shapes are F1c's (`work-wolfpack-23D3NgE`); F4 keeps local placeholders for the outbox item and conflict payload (see Divergence).

This page describes how the hub and machines keep writes safe across disconnects: idempotency keys, per-item revisions and `If-Match`, the event stream and its filters, the machine outbox and replay, hub-raised conflict cards, and hub-signed device tokens. It is the as-built view. The design lives in the restructure docs, which are frozen:

- [02. Work item](../design/restructure/02-work-item.md): the per-item `revision` counter, bumped on every write including Record appends, used as the `If-Match` value.
- [06. Contract](../design/restructure/06-contract.md): ETag and `If-Match`, `Idempotency-Key` (body hash, 7-day editable period, 422 `idempotency_mismatch`, carried by `wolfpack hub export`), `GET /v1/events` with `types` and `workspace` filters, the `resync` event, scope filtering, and the outbox boundary.
- [13. Console](../design/restructure/13-console.md): one widened outbox (work, Record, activity, contribution), the hub-raised conflict card on replay, and hub-signed device tokens verified offline with a cached public key for up to 72 hours.

Plan: [14. Plan](../design/restructure/14-plan.md), F1c and F4.

Where the code deviates from those docs, the reason is recorded in `docs/architecture/decisions/NNNN-short-title.md`.

## Wire shapes (F1c)

F1c (`work-wolfpack-23D3NgE`) defined these shapes. All live in `packages/protocol/src/v1/` and are re-exported from `v1/index.ts`.

| Shape | File | Exports |
|---|---|---|
| Idempotency record | `idempotency.ts` | `IDEMPOTENCY_HEADER`, `IdempotencyKeySchema`, `BodyHashSchema`, `IdempotencyRecordSchema`, `IdempotencySettingsSchema`, `DEFAULT_IDEMPOTENCY_RETENTION_DAYS`, `IdempotencyMismatchErrorSchema`, `classifyIdempotency`, `isIdempotencyExpired` |
| Revision and ETag | `revision.ts` | `RevisionSchema`, `IF_MATCH_HEADER`, `formatEtag`, `parseEtag`, `parseIfMatch`, `ifMatchHolds`, `PreconditionFailedDetailsSchema`, `PreconditionFailedErrorSchema`, `preconditionFailedDetails` |
| Outbox item | `outbox.ts` | `OutboxItemSchema` (union on `type`: work, record, activity, contribution), `OUTBOX_TYPES`, `idempotencyKeyOf`, `compareOutbox` |
| Conflict card | `outbox.ts` | `ConflictCardSchema`, `CONFLICT_RESOLUTIONS` |
| Signed-token claims | `token-claims.ts` | `TokenClaimsSchema`, `TokenScopeSchema`, `parseTokenScope`, `MAX_TOKEN_LIFETIME_SECONDS`, `isTokenExpired` |

Rules the shapes fix:

- **Idempotency.** Same scope and key with the same body hash replays the first answer; a different body is 422 `idempotency_mismatch`. Retention is the `retentionDays` setting (7 by default), passed into `isIdempotencyExpired`. The same header covers POST and batch PATCH. Hashing the body is the caller's job (`sha256:<hex>`).
- **Revision.** A non-negative integer on every item, bumped by every write: content, field, stage-only change and Record append alike. The item ETag is `<epoch>.<revision>` (decisions/0002-etag-epoch.md; amends F1c's `"<revision>"`): the epoch is 8 hex chars the hub regenerates on import, so a restored export never matches a pre-restore `If-Match`. Clients treat the ETag as opaque and echo it; `revision` stays a plain integer. A list ETag stays the page hash (`collectionEtag`). A stale `If-Match` is 412 `precondition_failed` per the contract (hubd answers 409 `conflict` with the same `details.etag` until F18) with `details` of one shape for both forms: `{ expected, current, etag }` (ETag strings) for a single item, `{ index, id, etag }` for a batch op. Batch `if_match` uses the same ETag grammar (`*` included). This is a wire change from F1b: opaque `if_match` strings such as `r1` are now rejected (no consumer outside protocol used them). Revisions are safe integers; `If-Match` compares epoch and revision (`ifMatchHolds`), and `*` matches any existing item. `revision` is not on `WorkItem` in `@wolfpack/work` yet; F7 adds it there.
- **Outbox.** One queue, replayed in order: `seq` first (a per-machine counter, immune to clock skew), then enqueue time, then id. The item `id` is the `Idempotency-Key`. Settings and secrets cannot be represented: no such type, and each `work` and `record` item's method and path must be a route in the v1 table (never `/v1/work/requests`, never a `..` segment); `ifMatch` is required for writes to an existing item, absent for a create, and optional on batch `PATCH /v1/work` (each op carries its own `if_match`). One exception: `POST /v1/activity` is not in the route table yet (it is today's hub route, rewritten and added in F11), so the activity item pins that literal path. `work` and `record` items carry `ifMatch`.
- **Conflict card.** Raised by the hub on a replay 412. Carries the queued write and the current item, both revisions and the item id. Resolutions are `reapply` and `discard`; there is no last-write-wins. A batch `PATCH /v1/work` that 412s maps to one card for the first failing op, taken from `details.index` and `details.id` (F4 raises it). The hold routes (`PUT`/`DELETE /v1/work/:id/hold`) require `ifMatch` in the outbox shape; F4 confirms the hub honours `If-Match` there, or relaxes it to optional.
- **Token claims.** `iss`, `jti`, `sub`, `scope`, `kid`, `iat`, `exp`; `exp - iat` is at most 72 hours. Scopes: `owner`, `device`, `wolf:<name>@<machine>`, `machine:<id>` (names: letters, digits, `.`, `_`, `-`; not only dots). `sub` is the holder id; the schema does not tie it to the scope text (F5 decides). The signing key lives in `pack.yaml`; machines cache the public key. No crypto here.

## Divergence from the F1c shapes

Resolved by work-wolfpack-4RWnLKp: the ETag is `<epoch>.<revision>` in protocol and hub (decisions/0002-etag-epoch.md); hubd signs F1c `TokenClaims` (`iss` is the pack id; scope is `device`, or `machine:<host id>` for a worker token; the lifetime is at most 72 h exactly, skew only in verification); hubd builds and checks the ETag with the protocol helpers; idempotency lines are written with `bodyHash` (old `h` lines still load; the value stays a bare hex sha-256, not `sha256:<hex>`). Still different:

- **Stale `If-Match`.** F1c: 412 `precondition_failed`. Hub: 409 `conflict` with `details.etag` until F18, because the memory package's Record compaction retries on 409 today.
- **Revision start.** F1c: a non-negative integer. Hub: items without the frontmatter key read as 1.
- **Outbox item.** F1c: `OutboxItemSchema` (strict union, `seq`, v1 paths such as `/v1/work/:id`). workerd keeps the local `outbox-item.ts`: its on-disk files carry `order` from the file name, legacy hub paths (`/contributions`, `/work/...`), `wolf`, `idempotencyKey`, `queuedAt` and replay bookkeeping, so the swap needs an on-disk migration and a path move to `/v1`; it waits for F12.
- **Conflict card.** F1c: `ConflictCardSchema` (revisions, `queued`, `current`, `machine`). Hub: approval kind `conflict` with `ConflictPayloadSchema` (`packages/protocol/src/work-approvals.ts`: etag strings, `mine`, and the `scope` and `hash` bookkeeping); approve is reapply, reject is discard. Stored approvals would need a migration; it waits for F7.

## Idempotency store

`packages/hubd/src/work-idempotency.ts`. Every work write (create, single PATCH, batch PATCH, request create) that carries `Idempotency-Key` goes through the same `once()`, so a resend gets the first answer instead of applying twice.

- Scope is `JSON.stringify([actor kind, actor id, key])` (wolf name or owner), so two actors may reuse a key and keys survive an export. Records written before the kind was added keep the old two-part scope `[id, key]`. A miss under the new scope falls back to the legacy scope of the same actor id and counts as a replay (same hash rules: another hash is 422, a record with no hash replays), and a pending conflict card filed under the old scope is found the same way. Legacy records are honoured until they age out.
- Request hash: sha-256 hex over `METHOD \n route pathname \n canonical JSON of the parsed body` (keys sorted at every depth, no body = `null`). The query string and `If-Match` are not part of it. The same key with another hash is 422 `idempotency_mismatch` and applies nothing.
- Legacy records (written before the hash existed) have no `h`: they replay silently whatever the new body, until they age out.
- Retention is 7 days from the first answer, by age only (no count cap). `HUBD_IDEMPOTENCY_KEEP_DAYS` (a number > 0) changes it; a resend after expiry applies again. A decided conflict answer lives in this store too, so it is kept only for this retention: a machine offline longer re-sends and files a second card.
- Storage: `<dataDir>/link/work-idempotency.jsonl`, append-only, fsynced per add, mode 0600, a torn last line is skipped. `wolfpack hub export` carries it and `import` restores it at 0600.

## Revision and If-Match

- Each work item file has a `revision` integer in its frontmatter, bumped on every write including Record appends.
- The ETag is `<epoch>.<revision>`. The epoch is 8 hex chars in `<dataDir>/work-epoch`, outside the exported KB, created when missing, so an `import` starts a new epoch and every older `If-Match` fails. Clients echo the ETag; the `revision` field in a read is informational.
- A GET with a matching `If-None-Match` answers 304.
- `assertIfMatch` runs inside the write queue. A mismatch is 409 `conflict` with `details.etag` (the current one). It becomes 412 `precondition_failed` at F18.
- Legacy fallback: a 16-hex body-hash ETag from a client that read before the upgrade still matches the body hash (logged). It matches on the body only, so stage or field-only changes pass for pre-upgrade clients until F18, when it is removed.
- `import` starts a new epoch (see above), so every queued or held outbox write becomes a stale replay and files a conflict card. Pending cards (`link/work-approvals.json`) are not exported, so held items file again on the new hub. Drain the machine outboxes before export and import.

## Event stream filters

`GET /v1/events`, `packages/hubd/src/events.ts` and `packages/protocol/src/v1/events.ts`.

- `types` (comma list) and `workspace` filters narrow a stream. The token's own scope applies on top.
- Scope table (`EVENT_SCOPE_ALLOW`; a group is the text before the first dot of the v1 type):

| Scope | Groups |
|---|---|
| owner, device | all v1 groups |
| wolf (awaits owner review) | work, request, thread, presence, pack, machine, wolf, workspace, kb, stream |
| machine (awaits owner review; no `presence`) | pack, machine, wolf, workspace, update, thread, stream |

  A null scope, unknown kind or unknown group is denied. A wolf or machine token bound to workspaces also sees only events of those workspaces.
- Legacy hub events are mapped to v1 types for filtering only (payloads are not changed): `work.changed` becomes `work.created|deleted|archived|assigned|stage-changed` or else `work.updated`; `work-request-changed` becomes `request.created` (pending) or `request.decided`; `work-graduated` becomes `work.graduated`; `kb.changed` becomes `kb.committed`; `sweep_*` become `kb.curated`; anything new is `unknown.event`. The workspace is the event's `domain`.
- Typed v1 events (`pack.revision`, `machine.online`, `machine.offline`, `wolf.state-changed`, `presence.changed`) are emitted with their real payloads and the full envelope (`{id: "<boot>:<seq>", type, at, actor, data}`); `data` is validated against the protocol schema before it is minted (an invalid payload is logged and dropped). `wolf.presence` is gone.
- Pack-wide events: those five and `kb.curated` without a domain pass every workspace filter and bound. Any other event without a domain is dropped by a workspace filter or bound.
- Wire: `id: <boot>:<seq>` plus `data:`. When a filtered stream skips events, the keepalive tick writes an id-only frame (`id: <boot>:<seq>`, no data) so a reconnect with `Last-Event-ID` does not trigger a needless resync; `: ka` comment frames otherwise.
- `resync` is always delivered, past every filter and scope. A cursor older than the buffer, from another boot, or at or below a lost-diff marker gets `resync`; a slow stream is sent `resync` and closed.

## Outbox and replay

`packages/workerd/src/outbox.ts`, `outbox-item.ts`, `outbox-flusher.ts`.

- Layout: `<configDir>/outbox/<ms15>-<seq6>-<id>.json`, one file per item, written temp, fsync, rename, fsync dir (0700 dir). The file name carries the order and is strictly increasing across restarts and clock steps back. Held items live in `conflicts/`, terminal rejects in `rejected/`.
- Id scheme: `id` is unique per machine and is the default `Idempotency-Key`; callers may pass a deterministic key. Ids use `[A-Za-z0-9._-]{1,128}`; reusing an id is `id_reused`.
- Item: `{id, type, order, wolf, method, path, body, idempotencyKey, ifMatch?, queuedAt, attempts?, lastError?, nextAttemptAt?, held?}`. Types: `contribution`, `work`, `record`, `activity`. Legacy contribution-only files are migrated in place on load.
- Transport: `flushOutbox` replays `work`, `record` and `activity` over HTTP (`httpOutboxSender`: item path on the hub URL, bearer token, `Idempotency-Key`, `If-Match`, `Wolfpack-Replay: 1`). Contributions stay on the worker link (`link.ts`) with its own ack window. Order is total per transport only; one total order arrives when F15 moves every lane to link frames.
- Strict order: nothing overtakes a failed item. 2xx removes. A thrown error, 5xx, 408 or 429 is transient: attempts, error and `nextAttemptAt` (1 s doubling to 5 min) are written on the item and the pass stops with `blocked`. Another 4xx moves the item to `rejected/` and the pass goes on. A disk error also ends the pass with `blocked` (`lastError` starts `disk:`); the key stays, so replay is safe.
- Conflicts: 409/412 sets the item aside in `conflicts/`. When the answer is a pending card (`code: conflict`, `details.status: pending`) the item is held; otherwise it is parked (kept, never re-sent). Held items are re-sent with the same key, body and If-Match when their backoff is due and are not part of the ordered queue. Later queued writes to the same item path wait behind a held item; other items go on.
- Flush loop: `createOutboxFlusher` runs in `run.ts` when the machine is paired. One pass at a time, the next scheduled after the previous ended (`outboxFlushMs`, default 5 s), stopped and awaited on shutdown. `blocked` and the held-card count are logged when they change (`[workerd] outbox: ...`); there is no UI.
- Limits: 10 000 items; `maxItemBytes` defaults to the contribution limit for every type.
- End to end test: `packages/workerd/src/outbox.e2e.test.ts` (hub down, order, lost ack, hub restart, stale If-Match approve and reject).

## Conflict cards

`packages/hubd/src/work-proxy.ts`, `work-approvals.ts`.

- Trigger: a write from a worker token with `Wolfpack-Replay: 1` (`REPLAY_HEADER`), an `Idempotency-Key` and an If-Match that no longer matches. The header is honoured for worker tokens only. Without it a stale If-Match stays a bare 409.
- The hub applies nothing, files one request of kind `conflict` and answers 409 `conflict` with `details: {etag, requestId, status: "pending"}`. A repeat with the same scope finds the pending card, so there is one card per queued write.
- Payload: `theirs {etag, revision, item, body}` (the item now), `mine {method, path, body, ifMatch}` (the queued write), `idempotencyKey`, and the hub bookkeeping `scope` and `hash`.
- Approve = keep mine: the write is applied on the current revision (no If-Match, the owner's approval is the authority; the assignee gate is not re-run), attributed to the requesting wolf, with a Record audit line and a console update. The applied answer is stored under the idempotency scope, so the machine's next re-send gets 2xx and clears its held item. Reject = keep theirs: a terminal 409 (`details.status: "rejected"`) is stored; the machine moves the held item to `rejected/`.
- A write that fails for good on approve, or whose item is gone, stores a terminal answer and closes the card as rejected with the reason. A conflict card stays decidable even when its item is gone.
- Coexistence: other request kinds keep one pending card per item; a conflict card does not count towards that.
- Crash safety: the card is saved `applying` before the write. A crash after the write but before the stored answer leaves it pending and applying; a re-approve is refused with 409 and the owner rejects it after checking the item. That residual window is accepted.

## Signed device tokens

`packages/hubd/src/signed-token.ts`, `signing-key.ts`.

- Format `wpt1.<base64url claims JSON>.<base64url Ed25519 signature>`, the signature over the ASCII string `wpt1.<payload>`. Opaque tokens have no dots, so the two never collide.
- Claims (F1c `TokenClaims`): `iss` (the pack id; `default` when none is set), `sub` (the paired opaque token id), `scope` (`device`, or `machine:<hostId>` for a worker token), `kid`, `iat`, `exp` (seconds), `jti`. `exp - iat` is at most 72 h exactly; the 60 s skew applies only to the `exp` and `iat` checks. A verifier rejects a token whose `iss` is not its own pack id, like a bad signature.
- Upgrade: signed tokens minted before this change (old scope, no `iss`) are rejected, and the device re-pairs to get a new one. Opaque tokens are unaffected.
- Opt-in per pairing code (`wolfpack device pair --signed`): redeem then returns `signedToken` and `publicKey` beside the opaque token. Without it nothing changes.
- Key: `<dataDir>/auth/signing-key.json` (0600 in a 0700 dir), created on first use, and not part of `wolfpack hub export` or `import`: a moved hub re-pairs and mints a new key. F5 moves the key to `pack.yaml`.
- Public key: returned by `/v1/pair` with a signed redeem; a machine caches it and verifies offline.
- Revocation: a signed token is bound to its device by `sub`; the hub refuses it as soon as that device is revoked. Offline verifiers only see `exp`, so revocation lags up to 72 h.

## Open

- Still local placeholders: the workerd outbox item (`packages/workerd/src/outbox-item.ts`), the conflict payload (`ConflictPayloadSchema` in `packages/protocol/src/work-approvals.ts`) and the `REPLAY_HEADER` value (see Divergence).
- No standalone public-key route: the key is only delivered by `/v1/pair`; a machine that lost it re-pairs.
- Token lifetime: the 24 h direct-path token versus the 72 h signed token (13-console.md ~190) is not reconciled.
- `EVENT_SCOPE_ALLOW` wolf and machine rows await owner review.
- `packages/client` `parseFrame` ignores id-only keepalive frames, so a client does not advance its cursor on them (F2).
- The console renders conflict cards generically; `apps/console/components/work/approval-request.tsx` needs a conflict branch showing both versions.
- 412 `precondition_failed` and the removal of the body-hash If-Match fallback land at F18.
- wolfd has no disk outbox for work writes: the wolf side (`packages/memory/src/work-record.ts`, `appendRecord` with a keyed PATCH, and `work-pending.ts`) keeps observations pending and retries, separate from the workerd outbox. Note for F12/F15.
- `maxItemBytes` uses the contribution limit for all item types.
- Until the outbox item and conflict card swap: an import turns every held or queued write into a new card (drain machine outboxes first), a decided conflict answer expires with the 7 day idempotency retention, and the legacy body-hash If-Match (removed at F18) misses stage and field-only changes. `V1_ERROR_STATUS` (`errors.ts`) supplies the 412 and 422 statuses.
- The hold routes (`PUT`/`DELETE /v1/work/:id/hold`) require `ifMatch` in the F1c outbox shape; the hub's handling is unconfirmed.
- Event payloads (`data`) are a separate F1c item.
