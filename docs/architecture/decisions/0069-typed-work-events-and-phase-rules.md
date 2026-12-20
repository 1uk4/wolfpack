# 0069: Typed `work.*` and `request.*` events; phase-based roll-up

Status: accepted (work-wolfpack-yEza2Oa F7-7; section "F7-10" added by work-wolfpack-kTYhdUX)

## F7-7: typed events

### Context

The hub bus emitted legacy frames (`work.changed`, `work-request-changed`, `work-graduated`) that were only *mapped* to v1 types for filtering; their payloads were not the F1c shapes. The console, the SDK shim and wolfd's graduation hook still read the legacy frames until F7-11.

### Decision

- **Additive.** The hub emits a native typed v1 event for every change, in addition to the legacy frame. A stream with no filter, or with `types: work.*`, receives both for now; the typed one has an `actor` in its envelope. Legacy frames and their mapping are removed in F7-11.
- **Payloads** (strict, `packages/protocol/src/v1/events.ts`):
  - `work.created` / `work.updated` `{itemId, revision}`: the revision after the write. Field-only ledger lines (criteria, area, title, links, summary, schedule, standing, move) collapse to one `work.updated` per item per batch.
  - `work.stage-changed` `{itemId, from, to}`; the hub keeps the last stage per item (seeded at start) because the ledger line only carries `to`. Hold emits only this event; `reassign` is `work.assigned` on the wire.
  - `work.assigned` `{itemId, assignee}`; `work.archived` / `work.deleted` `{itemId}`.
  - `work.record-appended` `{itemId, entryId}`. A Record line has no id of its own, so `entryId` is the item revision the append produced.
  - `work.graduation-requested` `{itemId, requestId, previewId}`: emitted when a graduate request is filed. `previewId` is the request id (the stored preview is the request's) until F7-9 turns previews into jobs and puts the job id here.
  - `work.graduated` `{itemId, date, contributionIds}`: `date` is the UTC day, `contributionIds` the den topic ids sent. Emitted for an approved graduate request and for a direct graduate.
  - `request.created` `{requestId, itemId, kind}` and `request.decided` `{requestId, itemId, kind, decision}` gained `itemId` and `kind` so a consumer routes without a refetch.
- Workspace = the item's domain. Scope rows are unchanged (`wolf`: work and request groups; `machine`: neither).
- **wolfd's graduation hook** (`harness/src/wolfd/hub-approvals.ts`. Now: `watchApprovals` in `packages/client/src/glue/hub-events.ts`) now reads typed `work.graduated` (both graduation paths) and approved `request.decided` for archive and reassign; it still accepts the legacy frames and drops the duplicate of one change by key. F7-11 removes the legacy branch.
- The hub contract suite skips typed envelopes: it checks the legacy frames.

## F7-10: roll-up, cancelled and Inbox

- **No hand-rolled done-sets remain in code.** The ≥13 sites of verify/02.md (`{shipped, live, archived}` literals in kb, memory, hubd, harness, console, cli) were already replaced by F1a/F6: kb's `isDoneStage` / `isCompleteStage` / `isComplete` wrap `isDone` / `isComplete` from `packages/work/src/phase.ts`; hubd (`work-writes`, `activity/derive`, `registry`), memory (`work-record`, `selector`), harness (`subagents`, `task-notice`) and the console `stage-phase.ts` call those wrappers; roll-up and auto-ship are `shipDecision` in `packages/work/src/rules.ts` (phases, with renamed-stage tests). F7-10 adds no new site. Left as names, by design: kb's `KB_STAGES` / `STAGE_ORDER` (stored-stage validation until F6 data migration), the console `prompt-flows.ts` stage list (a UI order list, console is out of scope) and activity verb `shipped` (a verb, not a stage).
- **Cancelled items keep an open Record until archived.** The Record closes on the `archived` flag only (`appendToRecord`), never on a closed phase. Pinned by a hubd test (a cancelled item takes a Record line; the same item archived refuses with `record_closed`).
- **The Inbox is a view: `isInbox` in `packages/work/src/rules.ts`** (null parent, not a container, not archived; any kind and stage, so a note's `idea` and `cancelled` stages are in it). The old Inbox container item is already gone (F7-4). The console work table's `loose` group (`work-table.ts`) keeps its own grouping; moving it to `isInbox` is console work for the next console task.

## F7-8: observations landing and flush (work-wolfpack-KjHv3PH)

- **Routes** (hub, `/v1/work/:id/...`): `POST observations` (the assignee wolf or the operator; body `{observations: [{id, content, work, timestamp?, feature?}], pending?}`; a worker token also needs the `write-items` role on the item's workspace and must be the assignee, else `request_forbidden` or 403 `not_assignee`; the wolf is named with `?wolf=` because the body is the observations), `GET observations` and `POST observations/flush` (owner device). The flush route is an addition to the route list in 01 and 06: it is the one place a test, the console or the graduation job can ask for a flush.
- **Tagged only.** An observation whose `work` is missing or names another item is refused: 400 `invalid_request`, `details.code: "untagged_observation"`, `details.ids` (comma list). The post is all or nothing.
- **Cap.** `WORK_OBSERVATIONS_CAP_DEFAULT` = 200 per item; `HubOptions.workObservationsCap` overrides it. Past the cap the oldest are dropped and the answer says how many (`dropped`). A repeated id is skipped (`duplicates`). Stored as `<dataDir>/work-observations/<id>.json`, atomic writes, one writer per item.
- **`pending`.** The wolf says how many tagged observations it still holds; the hub keeps the last value and quotes it in an offline warning (the hub cannot see a wolf's pool while the machine is down).
- **Flush is a link command**, kind `observations.flush` (args `{workId, wolf}`, 30 s timeout in `COMMAND_TIMEOUT_MS`). Decision 0033's list gains it; workerd advertises it only when it supervises wolves. workerd calls the wolf's wolfd on the supervisor's upstream (`POST /v1/wolves/:name/work/observations/flush`, a new wolfd route); wolfd pushes the pool lines tagged for the item with the SDK (`work.postObservations`) and leaves its pool alone (ids are stable, the hub dedupes). The result `{pushed}` returns on the link.
- **Warnings, never errors.** The flush route answers 200 with `warning: {code, message, pending}`: `wolf_offline` (no host, offline), `flush_timeout` (outcome unknown), `flush_unsupported`, `flush_failed`, `no_assignee`.
- SDK: `client.work.observations`, `postObservations({path, query: {wolf}, body})`, `flushObservations`. The legacy `direct` shim entry drops `query`, so `POST observations` uses `same(..., {query: true})`.

## F7-9: graduation job on the curator lane (work-wolfpack-iPhl6rP)

- **Routes** (hub, `/v1/work/:id/graduation...`): `POST preview` (`{flush?}`) answers 202 `{jobId}`; `GET` is the one status resource (`none | running | preview_ready{expiresAt, warnings} | graduated | error`); `POST confirm {token}`; `POST` (owner only) graduates the stored preview without a token; `GET observations` counts what the hub's observation store (F7-8) holds for the item and everything under it. A stored preview lives in `<dataDir>/graduation/<id>.json` and expires after 6 h (`graduationPreviewTtlMs` in tests); an expired or wrong token is 409 `preview_stale`.
- **The model call is the hub's.** `packages/hubd/src/services/graduation/graduation-job.ts` builds the input with memory's pure helpers (`graduationDistillInput`, `assembleGraduationPreview`), calls `distillTopic` through `Pick<Engine,"call">`, and stores the result. Memory's `previewGraduation` stays as the legacy wolf-side glue over the same two halves until F7-11/F18.
- **Lane.** One job at a time (a promise chain); the curator is paused (`curator.pause()`) for the model call, so no sweep shares the 1-CPU host. Nothing holds the work write queue: reads are file reads and the result is one atomic file write; confirm takes the queue only for its short ledger writes.
- **Tier and cap.** `kb settings` gain `graduation: {tier: main|smart|fast, maxCostUsd}` (default smart, $2, 0 < cap <= 100) and a `graduation` row in `rules.models`. The engine is wrapped with a per-graduation cost cap read from the engine's usage records: a call that starts over the cap or ends over it fails the job with 422 `cost_cap_exceeded` and stores no preview. There is no monthly cap.
- **Busy.** Preview asks the assignee's machine over the link (`graduation.busy`, args `{workId, wolf}`, 10 s): workerd asks wolfd (`POST /v1/wolves/:name/work/graduation/busy`, `runningReasonFor`), a running thread is 409 `assignee_busy`. Offline, unsupported or silent counts as not busy and the status carries a warning.
- **Observations.** `flush: true` runs the F7-8 flush first (its warning joins the status); the pending hub-held observations for the item and its tasks are added to the distill input.
- **Confirm.** The owner graduates now (`graduateDirect`, via `work`). The assignee wolf (role `write-items`, must be the assignee; any other wolf is refused) files one `graduate` approval carrying the preview, or graduates directly when the workspace gate `graduate` is `none`. Events: `work.graduation-requested` with `previewId` = the job id, and `work.graduated {date, contributionIds}`. `/graduate` and `/graduate-direct` keep working unchanged.
- **Handled in F7-11 (via `WorkClient` on `/v1/work`).** Memory's graduate module and the wolf routes `previewGraduation/confirmGraduation/graduationObservations` with the extension's wolf-side preview; the wolf-side thread-closing hook (`hub-approvals.ts`) stays.

## F7-11: callers off `/v1/workapi`

`/v1/workapi` and the hub's `X-API-Key` handling are deleted; every work caller (memory, kb, harness, workerd, desktop, devtools, the extensions' `WorkClient`) uses `/v1/work` with a Bearer token. The legacy bus events (`work.changed`, `work-request-changed`, `work-graduated`) stay until F18: the console listens for `work-request-changed`, while the harness already follows only the typed `work.graduated` and `request.decided`. No new decision number.

## F7-10 review confirmations

`isInbox` (packages/work/src/rules.ts) is the one Inbox predicate; hubd does not store an Inbox item, so its only reader-side use is still the legacy container-file skip in `work-reads.ts` (a file, not an item), which stays as is. The memory tool and read-route tests that modelled the Inbox as a parent container now model it as a view (a task with no parent, `partOf` null). Done-set sites were not re-audited against the F1a helpers in this round; the F7-10 audit stands.

## Final cleanup (review round 3)

- **Legacy bus events kept.** `work.changed`, `work-request-changed` and `work-graduated` are still emitted beside the typed events because the console UI listens for them. Removal is left for F16/F18; no console change in F7.
- **Audit actor for host tokens.** A worker (host) token that writes on `/v1/work` is audited as `by: host` with its `tokenId` and `hostId` (the contract in `hubd-auth.test.ts`), while the activity feed attributes the change to the wolf the token resolves to.
- **Graduation preview.** The queue is bounded (running plus waiting jobs, default 4): a start over the bound is 429 `rate_limited`. A confirm takes the stored preview once, so a concurrent confirm finds none until a failed take puts it back. A `busy` refusal from the curator (`pause()` on a sweep that outlives the bounded wait) ends the job as a typed `busy` error with a retry hint, not `engine_error`.

