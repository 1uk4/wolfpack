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
- **Revision.** A non-negative integer on every item, bumped by every write: content, field, stage-only change and Record append alike. The item ETag is `"<revision>"` and derives from nothing else. A list ETag stays the page hash (`collectionEtag`). A stale `If-Match` is 412 `precondition_failed` with `details: { expected, current, etag }`. `revision` is not on `WorkItem` in `@wolfpack/work` yet; F7 adds it there.
- **Outbox.** One queue, replayed in order (`seq`, then enqueue time). The item `id` is the `Idempotency-Key`. Settings and secrets cannot be represented: no such type, and each type's path is pinned to its own route family. `work` and `record` items carry `ifMatch`.
- **Conflict card.** Raised by the hub on a replay 412. Carries the queued write and the current item, both revisions and the item id. Resolutions are `reapply` and `discard`; there is no last-write-wins.
- **Token claims.** `iss`, `jti`, `sub`, `scope`, `kid`, `iat`, `exp`; `exp - iat` is at most 72 hours. Scopes: `owner`, `device`, `wolf:<name>@<machine>`, `machine:<id>`. The signing key lives in `pack.yaml`; machines cache the public key. No crypto here.

## Open

Behaviour, storage, replay, card raising, signing and verification are F4 (hub), F5 (tokens) and F12 (workerd) work. Event payloads (`data`) are a separate F1c item, not covered here.
