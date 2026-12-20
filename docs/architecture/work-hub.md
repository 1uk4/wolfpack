# Work items on the hub

Status: as built (F7, `work-wolfpack-Z03fPDO`). The task sections below were written task by task; the "Final state" section at the end is the hub as it ships.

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

**F7-4 (no holder, log or Inbox container; `.md` derived).** The fold ignores `work.noted`, `work.bound` and `work.unbound`; `boundBy`, `log` and `container` are gone from the item. A note (`note` op) is one Record line and writes nothing to the ledger. The old Inbox container is dropped by the fold and its children read as top-level; the Inbox is the null-parent items, and a unit may be parentless. The renderer emits no `container` and no `## Log`. `hubd work-compact --data-dir <dir> [--dry-run]` (hub stopped) rewrites old notes as Record lines (de-duplicated by a hash id) and drops the three line kinds from the ledger. `assertNotMixed` stays until the Record moves into the ledger (F7-5), and hubd reads still take `.md`-only items from their frontmatter until the migration (F7-9). See decision 0067.

**F7-5 (one Record with editable caps, and `/hold`).** The Record caps come from the workspace shape's `record` block (per-kind override, then workspace, then role default 240/20/6000, feature total 4000); a full Record is 409 `conflict` with `details.code: "log_full"`, and `LOG_FULL` is defined once. `recordAppend` and `note` share one Record path; a line is skipped only when all its ids are already in the Record, and each append bumps the revision. `PUT /v1/work/:id/hold` is the assignee-only start (ready to active stage, no assignee, no holder); `DELETE` is release (no write). A non-assignee wolf gets 403 `not_assignee` and an assign request is filed. `/claim` and `/unclaim` are gone. See decision 0068.

**F7-6 (requests, approve, reject).** Approve and reject on `/v1/work/requests/:rid` are owner-only: a wolf (worker) token is refused `request_forbidden` for assign, archive and graduate requests and the request stays pending (`hubd-approvals.test.ts`). Archiving sets the `archived` flag and appends one `work.archived` ledger event. No code change was needed; the tests pin it.

**F7-7 (typed events).** The hub emits one typed v1 event per change next to the legacy frame (`work.created`, `work.updated`, `work.stage-changed`, `work.assigned`, `work.record-appended`, `work.archived`, `work.deleted`, `work.graduation-requested`, `work.graduated`, `request.created`, `request.decided`), from `events.ts` (`workAppended`, `requestFiled`, `requestDecided`, `workGraduated`). Payloads and deviations (additive until F7-11, `entryId` is the revision, `previewId` is the request id until F7-9) are in decision 0069; tests `hubd-work-events.test.ts` and `v1/events.test.ts`. wolfd's graduation hook reads the typed frames.

F12 follow-up: the local work copy can now subscribe to `work.*` and `request.*` (`Last-Event-ID` resume, `resync`) instead of polling the Work API reads; the per-item etag stays `<epoch>.<revision>` and `work.created` / `work.updated` carry the revision. workerd's poller is unchanged.

**F7-10 (roll-up, cancelled, Inbox).** Roll-up and auto-ship read phases through the F1a helper (`shipDecision`, `isDone`, `isComplete`); no hand-rolled done-set is left in code (sites listed in decision 0069). A cancelled item's Record stays open until it is archived. The Inbox is the view `isInbox` (null parent, not a container, not archived, any kind or stage).

**F7-8 (observations and flush).** `POST /v1/work/:id/observations` lands tagged observations in a per-item store capped at 200 (`workObservationsCap`); untagged ones are 400 `untagged_observation` and nothing is stored. `GET` reads them with the wolf's last reported `pending`. `POST .../observations/flush` (owner) sends the `observations.flush` link command (30 s) to the assignee's machine; workerd asks wolfd, which pushes its tagged pool lines through the SDK. An offline or silent machine is a 200 with a `warning` carrying the last known pending count. A wolf token may post only for its own items (role plus assignee). Decision 0069 "F7-8".

**F7-9 (graduation job).** `POST /v1/work/:id/graduation/preview` answers 202 `{jobId}`; the hub distills on the curator's lane (one job at a time, curator paused during the model call, write queue untouched) on the `graduation` model tier under a per-graduation `maxCostUsd` cap (422 `cost_cap_exceeded`). `GET .../graduation` is the status, `POST .../confirm` files the approval (owner graduates now; gate `none` graduates directly), `GET .../graduation/observations` counts hub-held observations. The assignee's live thread is checked over the link (`graduation.busy`): running means 409 `assignee_busy`. Decision 0069 "F7-9".

(Later tasks fill in below.)

**F7-11 callers off `/v1/workapi`.** The hub serves one work API, `/v1/work`, with `Authorization: Bearer`. `/v1/workapi`, `work-proxy.ts` and the hub's `X-API-Key` handling are deleted (the old prefix is 404; a key header alone is 401). Callers now on `/v1/work` (the SDK where they are TypeScript): `@wolfpack/memory` (`HttpWorkRecordStore`, crawl `hub.ts`), `@wolfpack/kb-curate` (`httpNotePoster`), harness wolfd (`work-hub.ts`: memory-read, task-notice, noteOnFeature), the extensions' `WorkClient`, workerd's work copy (`/v1/workspaces`, then `/v1/work?domain=&fields=summary` per workspace), desktop `work-access.cjs` and `wolfpack pr prepare`. `WORK_ENDPOINT` is the hub's base URL everywhere. `GET /v1/work` gained `fields`, `archived`, `ids`, `partOf` (without a domain, scoped to the token's readable domains) and paging; `GET /v1/work/:id` carries `body` and is 404 outside a worker's readable domains; item reads share the stat-keyed fold cache (`work-state.ts`); a worker's keyed write is scoped, and its activity attributed, by the wolf its token resolves to. The three work shapes (hub `/v1/work`, the wolf's `/wolves/:name/work`, `/v1/workapi` with X-API-Key and `{error}` bodies) are now two: the third is gone and the agent no longer mounts `/work`. `packages/work-server`, the legacy local ledger server, is deleted (F18): the dev sandbox and the integration tests run hubd's `work-server` child process instead (`spawnWorkServer` in `@wolfpack/engine`, used by workerd and wolfd). Still emitted beside the typed events: `work.changed`, `work-request-changed`, `work-graduated` (the console UI listens for `work-request-changed`; F18). The outbox still maps a queued `/v1/workapi/...` path to `/v1/...` so files written before the upgrade replay.

**F7 review round 1.** (a) Worker tokens are gated on every `/v1/work` write like the proxy (`work-write-gate.ts`, decision 0065). (b) Revision and ETag come from the ledger: events carry a write id `w`, content writes append `work.content`, the `.md` revision is a rendered copy; `work-compact` starts a new epoch. A content-only batch may touch one item. F12's work copy keeps the `<epoch>.<revision>` shape; revision values changed once at the upgrade.

## Final state

**Routes (all under `/v1/work`, `Authorization: Bearer`; `/v1/workapi` is removed and 404).** `GET /v1/work` (query: `domain` or its alias `workspace`, `ids`, `stage`, `assignee`, `partOf`, `kind`, `area`, `fields=summary`, `archived`, `graduated`, `limit` 1..500, `cursor`; any other parameter is 400; paging is by id, `next` is the last id or null), `POST /v1/work`, `PATCH /v1/work` (batch, 1..50 ops), `GET|PATCH|DELETE /v1/work/:id`, `GET|POST /v1/work/:id/record`, `PUT|DELETE /v1/work/:id/hold`, `/v1/work/requests` and `/v1/work/requests/:rid` (owner approve/reject), `/v1/work/:id/observations` (+ `/flush`), `/v1/work/:id/graduation` (`preview`, `confirm`, status, `observations`).

**Gates.** A worker token acts as the wolf it resolves to (`X-Wolf`, else the host's only active wolf); an unresolvable wolf is refused, also on keyed writes. The write gate (`work-write-gate.ts`) needs the `write-items` role on the item's workspace, the assignee for anything but a note or Record line, and an open Record. Readable domains for a worker are those of ACTIVE wolves on its host (one rule for work and KB reads). Refusals: 403 `not_assignee`, 403 `request_forbidden`, 409 `conflict` with `details.code` `log_full`, `record_closed` or `parent_closed` (owners and workers alike). Create has no inherit-assignee rule: an explicit assignee wins.

**Revision and ETag.** `"<epoch>.<revision>"`; the revision is the count of distinct write ids among the item's ledger events (content writes leave `work.content`); the `.md` copy is rendered, never read. Compaction starts a new epoch. A keyed write replays its first answer, including a record hashed under the old `/v1/workapi` route. A content-only write renders first and appends its trace second (decision 0065 "content-write window").

**Events.** Typed `work.*` and `request.*` frames plus the legacy `work.changed`, `work-request-changed` and `work-graduated`, which stay because the console listens (F16/F18). A host token's writes are audited `by: host` with `tokenId` and `hostId`; activity is attributed to the wolf.

**Observations.** Per-item store, cap 200, tagged lines only; `flush` runs over the link on the assignee's machine.

**Graduation job.** One job at a time on the curator lane, at most 4 running or waiting (429 `rate_limited` over it); a preview is taken once by a confirm; a curator that cannot be paused (a sweep still running) ends the job with a retryable `busy` error. `assignee_busy` is 409.

**Removed.** `/v1/workapi`, `work-proxy.ts`, the hub's `X-API-Key`, `boundBy`, `log`, `container`, `/claim`, `/unclaim`. `packages/work-server` (deleted in F18).

