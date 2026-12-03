# Work items on the hub

Status: stub (F7-1, `work-wolfpack-lCREVWB`). Feature `work-wolfpack-Z03fPDO`. The "As built" section is filled task by task.

The hub is the only writer of work items and serves one `/v1/work` group. This page is the as-built view of that group. The design lives in the restructure docs, which are frozen:

- [02. Work item](../design/restructure/02-work-item.md): the item, its `revision`, the Record, the batch PATCH (section 6), start and hold (section 5), requests and gates (section 9).
- [01. Workspace](../design/restructure/01-workspace.md): "Graduation on the hub" (the summary runs on the hub, as a job on the curator lane) and "Routes".
- [06. Contract](../design/restructure/06-contract.md): ETag, `If-Match`, `Idempotency-Key`, batch PATCH.

Related as-built pages: [work.md](work.md) (vocabulary, phases, roles), [reliability.md](reliability.md) (idempotency store, revision and `If-Match`, conflict cards, outbox), [contract.md](contract.md) (the `/v1` route table).

Where the code deviates from the design, the reason is a decision record in `docs/architecture/decisions/` (F7 uses 0065 to 0069).

## Tasks

F7-1 this page. F7-2 one `/v1/work` with revision, ETag and an atomic batch. F7-3 conflict card on replay. F7-4 drop `boundBy`, `log`, `container`; the `.md` is derived. F7-5 one Record with editable caps, and `/hold`. F7-6 requests. F7-7 typed events. F7-8 observations and `flush`. F7-9 graduation job. F7-10 roll-up and Inbox rules. F7-11 callers off `/v1/workapi`.

## As built

**F7-2 (`/v1/work` on the hub).** `PATCH /v1/work` (batch, 1..50 ops, all or nothing), `GET /v1/work/:id`, `PATCH /v1/work/:id` (one field), `POST /v1/work/:id/record`. Every write carries `Idempotency-Key` dedupe and answers an `ETag` `"<epoch>.<revision>"`; a stale `If-Match` is 409 until F18. Batches are validated in an in-memory fold and appended once, no scratch directory. Decision 0065 records the deviations.

**F7-3 (conflict card on replay).** A replayed stale write (worker token, `Wolfpack-Replay: 1`, key, stale `If-Match`) on single PATCH, batch PATCH or `POST /v1/work/:id/record` files one F1c card per queued write (a batch: one card for its first failing op) and applies nothing; approve reapplies, reject discards, a resend gets the pending 409 until then. `work-conflict.ts` `fileStaleWrite` is shared with the legacy proxy and is what the F7-5 hold routes call. Stored legacy cards migrate on load. The workerd outbox now sends work writes to `/v1/work` as stored. Decision 0066.

(Later tasks fill in below.)
