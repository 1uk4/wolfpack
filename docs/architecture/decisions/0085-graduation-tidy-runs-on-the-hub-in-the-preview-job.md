# 0085: the graduation tidy runs on the hub, inside the preview job; the Record is replaced once, by a guarded write at confirm

Status: accepted (work-wolfpack-HB90nJp, F9d; owner ruling 2026-12-03)

## Context

Doc 08 §11 says the Record tidy "runs on the machine", through the wolf's final pass. The hub already runs the graduation preview as an async job (F7-9): it drains the assignee's observation pool, reads the plan and Record, distills on the `graduation` tier under the per-graduation cost cap, and stores the preview with an expiry. The hub is the only writer of the Record. Approval works while the machine is offline (08 §13, decision 5), so a tidy that needs the machine could not run then.

## Decision

- **Where.** The tidy runs on the hub inside the preview job, in the order drain, tidy, distill. The distill reads the tidied Record. It uses `tidyRecord` (`@wolfpack/memory`, a pure function with the model call injected) under the curator lane and the same cost-capped engine as the distill, so tidy and distill count against one `maxCostUsd`. No new route and no new wire command. This deviates from 08 §11 ("runs on the machine"); the machine's own final pass is unchanged and the wolf-side `previewGraduation` keeps working.
- **Nothing is written at preview.** The tidied Record is held with the stored preview (`<dataDir>/graduation/<item>.json`, field `tidy`) together with a SHA-256 of the Record section as it was when the tidy read it.
- **The preview shows it.** `GraduationPreview` gains two optional fields: `record {before, after, status, reason?}` (status `tidied`, `unchanged`, `skipped` or `already`; a miss in code keeps the original and says why: `lost-id`, `not-shorter`, `model-failed`, `too-long`) and `cost {tidyUsd, totalUsd, capUsd}`. Both are additive; a client that ignores them works as before. The spend is of the preview's own calls, so the owner sees it before confirming; confirming costs no model call.
- **The guarded replace.** At the owner's confirm (a direct graduation) or approval (the request a wolf filed carries the held tidy), the hub calls `replaceRecordIfUnchanged` (`packages/hubd/src/services/work/work-writes.ts`) inside the write queue, before the audit line and the send. It re-reads the Record, hashes it, and replaces it only when the hash equals the one the preview took. If anything was appended since, or the item is archived, nothing is written, the original stays and the audit line says so. A line is never lost. The graduation itself is never blocked by a refused replace.
- **One rewrite path.** This function is the only hub-side code that rewrites a Record; every other hub write stays `appendRecord` (the wolf's own final pass still writes its Record with `setRecord`).
- **The held tidy is the hub's own.** On a filed request it is the declared field `preview.tidy {recordHash, record}`; the route a wolf files requests through drops any `tidy` it sends, so only the preview job can cause a rewrite.
- **Cost cap.** A cost-cap refusal during the tidy ends the preview as `cost_cap_exceeded`; it is not turned into `model-failed`.
- **Hub limits.** The tidy and the distill run only in the async job, never on a request path (1 CPU, 30 s watchdog).

## Out of scope, recorded

- Machines other than the assignee's that hold topics for the item stay a follow-up (ruling 2); this record covers the tidy only.
- The "promote related topics?" card is deferred to the console work (F17) (ruling 4).
