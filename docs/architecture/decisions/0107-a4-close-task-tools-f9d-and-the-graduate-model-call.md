# 0107: A4 close: task tools on the SDK, F9d-6/7 verified, the legacy graduate model call stays until F7-11/F18

Status: accepted (work-wolfpack-GIgGX6M, F17f)

## Task tools (F14)
Closed, no code change. Every task tool in `extensions/wolfpack-memory/unified-tasks.ts` goes through `WorkClient` (`work-client.ts`), whose only transport is `createV1Client` from `@wolfpack/client` (`api.work.list/create/get/update/delete/hold/unhold/appendRecord/fileRequest`); the one `fetch` there is the SDK's injected transport that adds `X-Wolf`, actor and `Idempotency-Key` headers. No tool calls the old Work API. `task_schedule` takes the owner's local `scheduledFor` + `durationMinutes` and sends `schedule {at, minutes}` (ISO with offset), pinned by `task-schedule.test.ts`. `conversation-binding.ts` makes no hub call (exclusivity is the hub hold taken by `task_claim`).

## F9d-6/7 (decisions 0088, 0089)
Closed, no code change. Pending-promote marker: `packages/hubd/src/services/curator/pending-promotes.ts`; tests in `hubd.graduation.test.ts` ("approved while offline: the promote reaches the machine once when it comes back...", "a machine that never answered gets it again...", "approved while the machine is online: delivered at once, once") and `graduation-promote-command.test.ts` (once per item). Knowledge off: "knowledge off: the preview is refused 409 knowledge_disabled before any model call and stores nothing".

## F7-9: model call out of the graduate module
Partly done, remainder recorded. The hub runs graduation (`packages/hubd/src/services/graduation/graduation-job.ts`) through the pure halves `graduationDistillInput` and `assembleGraduationPreview`. What remains in `packages/memory/src/work/graduate.ts` is the legacy wolf-side glue (`distillPreview`, via `previewGraduation` / `prepareGraduation` / `confirmGraduation`), which still takes an `Engine` and imports `distillTopic`. To finish: replace the `engine: Engine` option with an injected `distill(input: DistillInput) => Promise<DistillResult>`, built by the caller (`extensions/wolfpack-memory/graduation.ts`, from `distillTopic(engine, ..., kb)`); update the ~46 `graduate.test.ts` call sites and `graduate-standing.test.ts` / `provenance.test.ts`. Deferred because the glue is deleted at F7-11/F18 and the churn is test-heavy for code with a short life.
