# 0042: Filing an owner-approval request is an SDK op

Status: accepted (work-wolfpack-21OnVFV, F14-3)

## Context

`task_graduate` and archiving through `task_stage` file an approval request with `POST /v1/work/:id/requests`. The hub serves it, but the v1 route table and the SDK had no entry, so the tool used a plain `fetch`, which the F14 rule (no `task_*` tool reaches the hub except through the SDK) forbids.

## Decision

- Additive: `POST /v1/work/:id/requests` joins the route table (body `CreateApprovalRequestBodySchema`, response `ApprovalResponseSchema`, extra error `conflict`), the permission map (`work.request`) and the SDK as `work.fileRequest`, passed straight through the transition shim.
- The request is sent under the wolf's own Bearer token, the one every other `task_*` call uses. The older second token (`WOLFPACK_HUB_TOKEN`) is no longer used for it.
- Filing is never saved in the offline outbox: a "queued" answer would persist nothing on the hub. A request already pending answers its id (409 with `details.requestId`) and the tool says so.
- Graduation only files a request. Nothing here approves or acts on one.
