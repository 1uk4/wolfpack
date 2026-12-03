# 0068: `/hold` is the assignee-only start; Record caps are workspace settings

Status: accepted (work-wolfpack-1Enqlvi, F7-5)

## Context

`claimItem` (POST `/claim`) assigned an unassigned item to the claimant and could bypass the reassign gate. The Record caps were two constants in hubd (6000 task, 4000 feature) and a second `LOG_FULL` lived in the memory package.

## Decision

- **`PUT /v1/work/:id/hold` is start; `DELETE` is release.** Assignee-only. It moves a ready-phase item to an active stage with the shape's `startPlan` and never sets an assignee or a holder. Already active is a 200 no-op. Release makes the same assignee check and writes nothing.
- **A non-assignee gets 403 `forbidden`, `details.code: "not_assignee"`.** A wolf caller also gets an assign (`reassign`) request filed for the owner (one pending per item; a repeat names the same `details.requestId`). The owner's own token is refused without a request. `owner` is a valid reserved assignee and no wolf can start it.
- **If-Match and replay.** The write goes through `keyedWrite`. A replayed outbox write with a stale If-Match files a conflict card whose queued body is `{stage: <target>}`, so approve applies the start as a stage patch.
- **`/claim` and `/unclaim` are removed** (`hubClaimWork`, `hubUnclaimWork`, `claimItem`). The SDK `work.hold`/`work.unhold` are direct; `claimWork`/`releaseWork` on the console client now call `/hold`.
- **Record caps are settings.** The workspace shape has `record: {lineMax, linesPerCall, totalMax, kinds: {<kind>: {...}}}` (workspace.yaml `record:` block, or `PATCH /v1/workspaces/:id` settings). Resolution: per-kind, then workspace, then the role default (240 / 20 / 6000, feature total 4000). A full Record answers 409 `conflict` with `details.code: "log_full"`. `LOG_FULL` is defined once (work package) and re-exported by protocol and memory.
- **One Record path.** `recordAppend` and `note` both use `appendToRecord`: closed-Record check, the limits, a line skipped only when all its ids are already in the Record, revision bump.

## Deviations

- The start rule is not the old `planStart` auto-assign; `startPlan` is called with the item's own assignee, so its assign branch cannot fire.
- `assertNotMixed` is left as is (content still lives in the `.md`); moving content into the ledger is not part of this task.

## `log_full` is 409 (review round)

The hub answers a Record over its cap with 409 `log_full` (it was 400 in the legacy proxy). Consumers checked: `extensions/wolfpack-memory` (`work-record.ts` maps 409 + `log_full`; `work-log.ts` compacts and retries on the code, not the status) already read the 409. The harness only mentions the code in a test fixture and the client SDK passes the typed code through. Nothing reads a 400 for it.

## Final cleanup (review round 3)

The `/hold` routes answer the gate's error codes (`not_assignee`, `request_forbidden`, `log_full`), not a second set of their own: the code the gate throws is the code the route returns.

