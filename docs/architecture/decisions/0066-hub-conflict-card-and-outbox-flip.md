# 0066: The /v1/work conflict card uses the F1c card, and the outbox flips to /v1/work

Status: accepted (work-wolfpack-hBu6q2m, F7-3)

## Context

F4 raised the needs-you conflict card only on the legacy `/v1/workapi` proxy, in a local payload (`theirs`, `mine`, etag strings). F1c's `ConflictCardSchema` was left unused (reliability.md, Divergence), and F12's outbox sent work writes to `/v1/workapi` through one routing table (decision 0032) because `/v1/work` had no card, no key dedupe, and no batch or Record route. F7-2 (decision 0065) added the routes and the keyed writes.

## Decision

- **One card, F1c shape.** `ConflictPayloadSchema` is now `{card: ConflictCard, queuedIfMatch, currentEtag, currentBody, idempotencyKey, scope, hash}`. `card` is F1c's `ConflictCardSchema` (queued write, the item as it is now, both revisions, machine, resolutions `reapply` and `discard`); the rest is hub bookkeeping. The approval request keeps kind `conflict`; approve is reapply, reject is discard. No last-write-wins.
- **Both surfaces file it.** `packages/hubd/src/services/work/work-conflict.ts` (`fileStaleWrite`) is the single If-Match check that files the card on a replay (`Wolfpack-Replay: 1` from a worker token). `PATCH /v1/work/:id`, batch `PATCH /v1/work` and `POST /v1/work/:id/record` call it inside `keyedWrite`; the legacy proxy calls it too. The F7-5 hold routes call the same function (`outboxType` `work`). A live write keeps the plain 409 (412 at F18). A pending card is returned but not stored as the key's answer (`ctx.unstored`), so the owner's later decision is the stored answer.
- **Batch.** A stale op in a batch replay files one card for the first failing op, as a single `PATCH /v1/work/:id` of that op's fields; nothing in the batch is applied. Approve reapplies that op alone. The batch's other ops are not on the card (the machine's outbox sends one item per write, so a batch replay is rare).
- **Record.** A stale Record append files a card with `outboxType` `record`; approve appends the lines and stores `{ok, etag, added}`.
- **Stored cards migrate on load.** `migrateConflictPayload` (protocol) reads the old shape as the new one: machine is the requesting wolf, type is `record` for a `/record` path, expected revision is parsed from the old `ifMatch` (a body-hash `If-Match` that is not an ETag is stored as one below the current revision). The file keeps the old shape until its next save. Approving an old card still works, and a card whose path is `/v1/workapi/...` answers the legacy shape.
- **The outbox flips.** `outbox-routes.ts` no longer maps create, PATCH or the Record to `/v1/workapi`: they are sent as stored on `/v1/work`. One row remains: the Record body fills `at`, `src`, `ids` for lines that lack them. `outbox-migrate` already moved `/v1/workapi/work/...` to `/v1/...`, so no change there. Hold routes are not served until F7-5.

## Consequences

- The console's conflict card renders generically; it reads `conflict.card` instead of `conflict.theirs/mine` only when its conflict branch is built (open in reliability.md).
- `/v1/workapi` still answers until F7-11.
- Flipping is verified by `offline.acceptance.test.ts` (lost ack replays once on `/v1/work`) and `outbox.conflict.test.ts` (stale replay files one card, approve and reject clear the held item).
