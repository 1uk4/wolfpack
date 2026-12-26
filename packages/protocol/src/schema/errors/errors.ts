import { z } from "zod";

// --------------------------------------------------------------- errors

export const ErrorCodeSchema = z.enum([
  "busy",
  "not_found",
  "unauthorized",
  /** The caller is identified but this operation is owner-only (actor kind operator). */
  "forbidden",
  "version_mismatch",
  "engine_error",
  "invalid_request",
  /** The wolf's memory is inert or not loaded (fail-closed gate): memory actions have nothing to run. */
  "memory_unavailable",
  /** Promote needs KB roots and this wolf has none; consolidate still works. */
  "promote_unavailable",
  /** A promote is running; consolidate would queue behind it, so it is refused. Retry later. */
  "memory_busy",
  /** The KB routes: this wolf has no KB roots (graph, entries), or is not the librarian (pipeline). */
  "kb_unavailable",
  /** The thread is closed history (its feature graduated): reads work, sends are refused. */
  "thread_closed",
  /** Remove: the thread is still open; close it first. */
  "thread_open",
  /** Reopen: the thread's work item has graduated or been archived, so its thread stays closed. */
  "thread_graduated",
  /** Graduation: the work item is not ready to graduate (the message says why: "2 tasks open"). */
  "not_ready",
  /** Graduation: the preview token is unknown, used, expired or for another item. Preview again. */
  "preview_stale",
  /** Graduation: the feature's thread still has a turn or sub-agents running. Wait until it is idle. */
  "thread_running",
  /** Hub claim: the item (or its feature) is held by another wolf; `details.holder` names it. */
  "conflict",
  /** A work item already has a pending approval request; `details.requestId` names it. */
  "request_pending",
  /** A worker token tried to decide an approval request, or to graduate/archive/reassign directly: file a request instead. */
  "request_forbidden",
  /** A request body is over its cap (e.g. a prompt override over 64 KB). */
  "too_large",
  /** Too soon to repeat this (e.g. a restart within a minute of the last start). `details.retryAfterSeconds` (a number) says when; the error is retryable. */
  "rate_limited",
  /** A pack write (PUT/PATCH /v1/pack, machine and wolf writes) arrived without If-Match: read first, then send the ETag back. */
  "precondition_required",
  /** A write's If-Match is stale (the item or pack changed since it was read): `details.etag` is the current one. */
  "precondition_failed",
  /** knowledge.enabled is off on the hub: contributions and graduation are refused; reads keep working. */
  "knowledge_disabled",
  /** Graduation (F7-9): the assignee's live thread on the item is running; wait until it is idle. */
  "assignee_busy",
  /** Graduation (F7-9): the model calls of one graduation reached the per-graduation `maxCostUsd` cap; nothing was written. */
  "cost_cap_exceeded",
  /** A relayed machine did not answer in time (no response head, or its link missed its heartbeats). Retryable. */
  "machine_timeout",
  /** A feature needs a setting that is not set yet (the speech-to-text key). 409; the console hides the feature. */
  "not_configured",
  /** A use of a provider key (chat, memory, dictation) is switched off in Settings → Connections. 409; the message names the use and the provider. */
  "use_off",
  /** A client stalled mid-upload: the hub stopped waiting for the rest of the body (408). Retryable. */
  "request_timeout",
  /** The hub's stored graph positions file exists but cannot be read or parsed. It is never overwritten; fix or remove the file. */
  "positions_unreadable",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ErrorEnvelopeSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  retryable: z.boolean(),
  /** Additive, structured facts about the refusal (a graduation `busy` carries `{kind}`, the kind of job that is running). */
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

/**
 * `details.reason` on a 400 `invalid_request` from POST /v1/contributions when the hub refused the contribution because it may hold a secret.
 * The crawl client treats ONLY this 400 as a per-entry refusal (the other entries still go); any other 400 aborts the release. Pinned here so
 * the hub (writer) and the client (reader) cannot drift apart.
 */
export const SECRET_REFUSAL_REASON = "secret_detected";

/** Stable HTTP status per error code. Clients map errors from `code`, never from status. */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  busy: 409,
  not_found: 404,
  unauthorized: 401,
  forbidden: 403,
  version_mismatch: 426,
  engine_error: 502,
  invalid_request: 400,
  memory_unavailable: 409,
  promote_unavailable: 409,
  memory_busy: 409,
  kb_unavailable: 409,
  thread_closed: 409,
  thread_open: 409,
  thread_graduated: 409,
  not_ready: 409,
  preview_stale: 409,
  thread_running: 409,
  conflict: 409,
  request_pending: 409,
  request_forbidden: 403,
  too_large: 413,
  rate_limited: 429,
  precondition_required: 428,
  precondition_failed: 412,
  knowledge_disabled: 409,
  assignee_busy: 409,
  cost_cap_exceeded: 422,
  machine_timeout: 504,
  request_timeout: 408,
  positions_unreadable: 500,
  not_configured: 409,
  use_off: 409,
};
