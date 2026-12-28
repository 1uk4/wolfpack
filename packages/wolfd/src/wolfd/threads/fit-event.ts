/**
 * A thread event as sent on the stream. The hub drops a stream whose unfinished block passes 1 MiB, and the same event
 * comes back on every reconnect, so no event may be bigger. A snapshot first keeps only the newest messages that fit
 * (the client reads older ones through `before`); what is still too big has its long strings cut. Ids never change, so
 * cursors resume as before, and the thread read (`GET /v1/threads/:id`) still returns everything.
 */
import type { ThreadDetail, ThreadEvent } from "@wolfpack/protocol";
import { sliceSafe } from "./messages.js";

/** Under the hub's 1 MiB, with room for the SSE framing. */
const EVENT_MAX_CHARS = 768 * 1024;
/** Cut strings never go below this, so ids, names and timestamps stay whole. */
const MIN_STRING = 256;

export function eventJson(ev: ThreadEvent): string {
  let json = JSON.stringify(ev);
  if (json.length <= EVENT_MAX_CHARS) return json;
  let fitted = ev.type === "snapshot" ? { ...ev, thread: newestThatFit(ev.thread, json.length) } : ev;
  json = JSON.stringify(fitted);
  for (let max = 128 * 1024; json.length > EVENT_MAX_CHARS && max >= MIN_STRING; max /= 2) {
    fitted = cut(fitted, max) as typeof fitted;
    json = JSON.stringify(fitted);
  }
  // Thousands of tool calls in one message: keep the latest ones until it fits.
  for (let keep = 512; json.length > EVENT_MAX_CHARS && keep >= 1 && fitted.type === "snapshot"; keep = Math.floor(keep / 2)) {
    const messages = fitted.thread.messages.map((m) => (m.tools ? { ...m, tools: m.tools.slice(-keep) } : m));
    fitted = { ...fitted, thread: { ...fitted.thread, messages } };
    json = JSON.stringify(fitted);
  }
  return json;
}

/** The thread with only its newest messages (at least one), marked as paged. */
function newestThatFit(thread: ThreadDetail, total: number): ThreadDetail {
  const sizes = thread.messages.map((m) => JSON.stringify(m).length + 1);
  let size = total;
  let start = 0;
  while (size > EVENT_MAX_CHARS && start < sizes.length - 1) size -= sizes[start++]!;
  const messages = thread.messages.slice(start);
  return start === 0 ? thread : { ...thread, messages, hasMore: true, cursor: messages[0]!.id };
}

/** A copy with every string cut to `max`; a tool call that lost text is marked the way a capped one is. */
function cut(value: unknown, max: number): unknown {
  if (typeof value === "string") return value.length <= max ? value : `${sliceSafe(value, max)}…`;
  if (Array.isArray(value)) return value.map((v) => cut(v, max));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cut(v, max)]));
  const call = value as { callId?: unknown; args?: unknown; result?: unknown };
  if (typeof call.callId === "string") {
    if (typeof call.result === "string" && out.result !== call.result) out.resultTruncated = true;
    if (call.args && typeof call.args === "object" && JSON.stringify(call.args) !== JSON.stringify(out.args))
      out.args = { ...(out.args as object), _truncated: true };
  }
  return out;
}
