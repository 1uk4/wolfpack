# Reliability

Status: wire shapes only (F1c, `work-wolfpack-23D3NgE`). **Nothing here is implemented yet.** The shapes are Zod schemas and pure helpers in `@wolfpack/protocol`; no hub, workerd, wolfd or client code uses them. F4 (reliability implementation) owns the as-built content of this page and replaces the "Shapes" section with what it builds.

The design is frozen:

- [02. Work item](../design/restructure/02-work-item.md): the per-item `revision`.
- [06. Contract](../design/restructure/06-contract.md): `Idempotency-Key`, ETag and `If-Match`, errors, signed tokens.
- [13. Console](../design/restructure/13-console.md): hub-optional mode, the outbox, conflicts, offline auth.

## The five shapes

All live in `packages/protocol/src/v1/` and are re-exported from `v1/index.ts`.

| Shape | File | Exports |
|---|---|---|
| Idempotency record | `idempotency.ts` | `IDEMPOTENCY_HEADER`, `IdempotencyKeySchema`, `BodyHashSchema`, `IdempotencyRecordSchema`, `IdempotencySettingsSchema`, `DEFAULT_IDEMPOTENCY_RETENTION_DAYS`, `IdempotencyMismatchErrorSchema`, `classifyIdempotency`, `isIdempotencyExpired` |
| Revision and ETag | `revision.ts` | `RevisionSchema`, `IF_MATCH_HEADER`, `formatEtag`, `parseEtag`, `parseIfMatch`, `ifMatchHolds`, `PreconditionFailedDetailsSchema`, `PreconditionFailedErrorSchema`, `preconditionFailedDetails` |
| Outbox item | `outbox.ts` | `OutboxItemSchema` (union on `type`: work, record, activity, contribution), `OUTBOX_TYPES`, `idempotencyKeyOf`, `compareOutbox` |
| Conflict card | `outbox.ts` | `ConflictCardSchema`, `CONFLICT_RESOLUTIONS` |
| Signed-token claims | `token-claims.ts` | `TokenClaimsSchema`, `TokenScopeSchema`, `parseTokenScope`, `MAX_TOKEN_LIFETIME_SECONDS`, `isTokenExpired` |

Rules the shapes fix:

- **Idempotency.** Same scope and key with the same body hash replays the first answer; a different body is 422 `idempotency_mismatch`. Retention is the `retentionDays` setting (7 by default), passed into `isIdempotencyExpired`. The same header covers POST and batch PATCH. Hashing the body is the caller's job (`sha256:<hex>`).
- **Revision.** A non-negative integer on every item, bumped by every write: content, field, stage-only change and Record append alike. The item ETag is `"<revision>"` and derives from nothing else. A list ETag stays the page hash (`collectionEtag`). A stale `If-Match` is 412 `precondition_failed` with `details` of one shape for both forms: `{ expected, current, etag }` for a single item, `{ index, id, etag }` for a batch op. Batch `if_match` uses the same ETag grammar (`*` included). This is a wire change from F1b: opaque `if_match` strings such as `r1` are now rejected (no consumer outside protocol used them). Revisions are safe integers. `revision` is not on `WorkItem` in `@wolfpack/work` yet; F7 adds it there.
- **Outbox.** One queue, replayed in order: `seq` first (a per-machine counter, immune to clock skew), then enqueue time, then id. The item `id` is the `Idempotency-Key`. Settings and secrets cannot be represented: no such type, and each `work` and `record` item's method and path must be a route in the v1 table (never `/v1/work/requests`, never a `..` segment); `ifMatch` is required for writes to an existing item, absent for a create, and optional on batch `PATCH /v1/work` (each op carries its own `if_match`). One exception: `POST /v1/activity` is not in the route table yet (it is today's hub route, rewritten and added in F11), so the activity item pins that literal path. `work` and `record` items carry `ifMatch`.
- **Conflict card.** Raised by the hub on a replay 412. Carries the queued write and the current item, both revisions and the item id. Resolutions are `reapply` and `discard`; there is no last-write-wins. A batch `PATCH /v1/work` that 412s maps to one card for the first failing op, taken from `details.index` and `details.id` (F4 raises it). The hold routes (`PUT`/`DELETE /v1/work/:id/hold`) require `ifMatch` in the outbox shape; F4 confirms the hub honours `If-Match` there, or relaxes it to optional.
- **Token claims.** `iss`, `jti`, `sub`, `scope`, `kid`, `iat`, `exp`; `exp - iat` is at most 72 hours. Scopes: `owner`, `device`, `wolf:<name>@<machine>`, `machine:<id>` (names: letters, digits, `.`, `_`, `-`; not only dots). `sub` is the holder id; the schema does not tie it to the scope text (F5 decides). The signing key lives in `pack.yaml`; machines cache the public key. No crypto here.

## Open

`V1_ERROR_STATUS` (`errors.ts`) is a dependency: the 412 and 422 statuses come from it.

Behaviour, storage, replay, card raising, signing and verification are F4 (hub), F5 (tokens) and F12 (workerd) work. Event payloads (`data`) are a separate F1c item, not covered here.
