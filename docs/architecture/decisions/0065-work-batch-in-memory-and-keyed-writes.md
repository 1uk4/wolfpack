# 0065: A work batch is validated in memory and appended once; every /v1/work write is keyed

Status: accepted (work-wolfpack-Z03fPDO, F7-2 work-wolfpack-AuW1yc4)

## Context

Design 02 §6 says a batch "applies in one short write and is not copied to a scratch directory". Before F7-2 hubd copied the work store to a `hubd-stage-*` scratch directory, ran the ops there and re-ran them on the real ledger. Only the legacy proxy honoured `Idempotency-Key`. Single PATCH accepted several fields in one op.

## Decision

- **In-memory fold.** `@wolfpack/kb` gains `runWorkTransaction` / `flushWorkTransaction` (`client/work-store.ts`). Inside a transaction `appendWorkLedger` and `commitWorkItem` write to memory; `readWorkLedger` and `resolveWorkItem` read the real files plus the pending events and bodies. The kb work-ops are unchanged: each op in a batch is validated against the fold of every op before it. `applyBatch` (hubd `work-writes.ts`) runs the ops, then does ONE ledger append (the commit point), then re-renders each touched item's `.md` once. A failing op throws before any byte is written, so the ledger and every `.md` are byte-identical. The scratch directory, `stageRoot` and `sweepStageDirs` are gone.
- **Revision.** The item's `.md` revision (frontmatter) bumps once per item per write, so a batch of three ops on one item is one revision. The ETag stays `"<epoch>.<revision>"`. A Record append that adds nothing (a replay) writes nothing and does not bump.
- **Deviation: content and ledger ops still cannot share a batch.** `assertNotMixed` stays. Body, section and Record text live only in the `.md` until F7-4/F7-5 move the Record into the ledger, so there is no single write that commits both. A batch of content ops alone, or of ledger ops alone, works. Revisit at F7-5.
- **Single PATCH is one field.** `SinglePatchWorkOpSchema` rejects zero or several fields (`invalid_request`). `recordAppend` (`op`, `lines`, `group`) counts as one. The `{ops: [...]}` body on `PATCH /v1/work/:id` is kept for the legacy callers until F7-11.
- **Batch route.** `PATCH /v1/work` takes 1..50 ops on distinct items, each with `if_match`, and answers `{results: [{id, etag}]}`. A stale `if_match` is 409 `conflict` with details `{index, id, etag}` (strings; F18 turns it into 412 `precondition_failed`); an unknown item is 404 `not_found` with `{index, id}`. The F7-3 conflict-card hook is the `assertIfMatch` call in each handler.
- **Keyed writes.** Create, single PATCH, batch and `POST /v1/work/:id/record` all go through one `keyedWrite` in the write queue. A seen key replays the first answer before If-Match is checked (a resend after a lost ack is not a false 409); the same key with another body is 422 `idempotency_mismatch`. Same store and scope as the legacy proxy.
- **Typed errors.** The not-found throws in `work-writes.ts` are now `HubError`. `mapWorkError` and `GUARD_MESSAGES` still map kb error messages: the kb work-ops throw plain `Error`, run by my-hub too, and F8 owns kb internals.

## Not flipped

F12's `outbox-routes.ts` still sends to `/v1/workapi`: the needs-you conflict card on a stale replay exists only there until F7-3. The todo in `offline.acceptance.test.ts` stays.

## Consequences

`GET /v1/work/:id` is new on the hub (`{item, etag}`, `ETag` header, 304 on `If-None-Match`). It sits after `/v1/work/requests` in the route table because `matchRoute` takes the first match. An export does not carry `work-epoch`; an import starts a new epoch, so only the revision survives a move.
