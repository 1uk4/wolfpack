/**
 * Follows the hub's `GET /v1/events` for `work-request-changed` and hands approved ones to the caller, and likewise for `work-graduated`
 * (the owner graduated an item directly, no request). The hub performs the
 * graduation itself on owner approval; wolfd only has to close the feature thread and unbind the other holders live.
 * Reconnects with backoff; an event missed while offline is caught by `closedReasonOf` (the item is graduated/archived).
 */
import { createV1Client, isV1Error } from "@wolfpack/client";
import { hubTargetFromEnv } from "@wolfpack/memory";

export interface ApprovedRequest {
  /** Absent for a direct graduation (`work-graduated`): no request exists. */
  requestId?: string;
  itemId: string;
  kind: "graduate" | "archive" | "reassign";
  status: "approved";
  domain?: string;
}

export interface HubEventsTarget {
  /** Hub base URL (no trailing path). */
  url: string;
  token: string;
}

/** The hub behind this wolf: WOLFPACK_HUB_URL/TOKEN, else the Work endpoint (`<hub>/v1/workapi`) with the Work token. */
export function hubEventsTargetFrom(env: NodeJS.ProcessEnv, work?: { endpoint?: string; token?: string }): HubEventsTarget | undefined {
  // A hub URL without a token does not count (the event stream needs one): fall through to the Work endpoint.
  const hubEnv = env.WOLFPACK_HUB_URL?.trim() && env.WOLFPACK_HUB_TOKEN?.trim() ? env : {};
  const t = hubTargetFromEnv(hubEnv, work);
  return t?.token ? { url: t.baseUrl, token: t.token } : undefined;
}

/** Starts following the hub; returns the stop function. */
export function watchApprovals(
  target: HubEventsTarget,
  onApproved: (r: ApprovedRequest) => void | Promise<void>,
  log: (l: string) => void = () => {},
  opts: { retryMs?: number } = {},
): () => void {
  const ctl = new AbortController();
  const retryMs = opts.retryMs ?? 5_000;
  // One client for the life of the watcher. Its stream already resumes with Last-Event-ID and retries a dropped connection
  // itself (same base as ours); this loop only restarts it after it gave up.
  const client = createV1Client({ baseUrl: target.url.replace(/\/$/, ""), token: target.token, client: "wolfd/1.0.0", streamRetryBaseMs: retryMs });
  void (async () => {
    let fails = 0;
    let rejected = false;
    while (!ctl.signal.aborted) {
      try {
        for await (const frame of client.events.stream(undefined, { signal: ctl.signal })) {
          // A frame means the hub is up and the token works: the next failure starts a fresh backoff and is logged again.
          fails = 0;
          rejected = false;
          let ev = frame as Partial<ApprovedRequest> & { type?: string };
          if (ev.type === "work-graduated" && typeof ev.itemId === "string") ev = { itemId: ev.itemId, kind: "graduate", status: "approved", ...(typeof ev.domain === "string" ? { domain: ev.domain } : {}) };
          else if (ev.type !== "work-request-changed" || ev.status !== "approved" || typeof ev.itemId !== "string") continue;
          try { await onApproved(ev as ApprovedRequest); } catch (e) { log(`approval ${ev.requestId ?? ev.itemId}: ${e instanceof Error ? e.message : String(e)}`); }
        }
      } catch (e) {
        if (ctl.signal.aborted) return;
        // A refused token will not heal by retrying soon: wait the longest backoff, and say so once.
        rejected = isV1Error(e, "unauthenticated") || isV1Error(e, "forbidden");
        if (fails++ === 0) log(`hub events: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}; retrying`);
      }
      await new Promise((r) => {
        const t = setTimeout(r, rejected ? 60_000 : Math.min(retryMs * 2 ** Math.min(fails, 5), 60_000));
        t.unref();
        ctl.signal.addEventListener("abort", () => { clearTimeout(t); r(undefined); }, { once: true });
      });
    }
  })();
  return () => ctl.abort();
}
