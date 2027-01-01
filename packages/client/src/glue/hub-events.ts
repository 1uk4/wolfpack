/**
 * Follows the hub's `GET /v1/events` for `request.decided` and hands approved ones to the caller, and likewise for `work.graduated`
 * (the owner graduated an item directly, no request). The hub performs the
 * graduation itself on owner approval; wolfd only has to close the feature thread and unbind the other holders live.
 * Reconnects with backoff; an event missed while offline is caught by `closedReasonOf` (the item is graduated/archived).
 */
import { createV1Client } from "../index.js";
import { isV1Error } from "../index.js";
import { hubTargetFromEnv } from "./hub-target.js";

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

/** The hub behind this wolf: WOLFPACK_HUB_URL/TOKEN, else the Work endpoint (the hub base URL) with the Work token. */
export function hubEventsTargetFrom(env: NodeJS.ProcessEnv, work?: { endpoint?: string; token?: string }): HubEventsTarget | undefined {
  // The event stream needs a token, so the hub env counts only with one; otherwise the Work endpoint.
  const hubEnv = env.WOLFPACK_HUB_URL?.trim() && env.WOLFPACK_HUB_TOKEN?.trim() ? env : {};
  const t = hubTargetFromEnv(hubEnv, work);
  return t?.token ? { url: t.baseUrl, token: t.token } : undefined;
}

/** Starts following the hub; returns the stop function. */
export function watchApprovals(
  target: HubEventsTarget,
  onApproved: (r: ApprovedRequest) => void | Promise<void>,
  log: (l: string) => void = () => {},
  opts: {
    retryMs?: number;
    onInstructionsChanged?: (ev: { workspace: string; name: string; revision: number; deleted: boolean }) => void;
    onPackSkillsChanged?: () => void;
    onResync?: () => void;
    /** `true` on each keepalive (the hub sends them after any replay), `false` when a connection ends. */
    onAlive?: (alive: boolean) => void;
  } = {},
): () => void {
  const ctl = new AbortController();
  const retryMs = opts.retryMs ?? 5_000;
  // One client for the life of the watcher. Its stream already resumes with Last-Event-ID and retries a dropped connection
  // itself (same base as ours); this loop only restarts it after it gave up.
  const client = createV1Client({ baseUrl: target.url.replace(/\/$/, ""), token: target.token, client: "wolfd/1.0.0", streamRetryBaseMs: retryMs });
  void (async () => {
    let fails = 0;
    let rejected = false;
    /** Approvals already handed over: a replayed frame after a reconnect is not handled twice. */
    const handled = new Set<string>();
    /** Where the stream got to: a restarted one resumes there, and the hub replays or says `resync`. */
    // With no resume point the hub would replay nothing and say nothing: "0:0" is no hub's, so it answers `resync`.
    let lastEventId = "0:0";
    const onEventId = (id: string) => void (lastEventId = id);
    while (!ctl.signal.aborted) {
      try {
        const alive = { onComment: () => opts.onAlive?.(true), onDisconnect: () => opts.onAlive?.(false) };
        for await (const frame of client.events.stream(undefined, { signal: ctl.signal, onEventId, lastEventId, ...alive })) {
          // A frame means the hub is up and the token works: the next failure starts a fresh backoff and is logged again.
          fails = 0;
          rejected = false;
          const f = frame as { type?: string; workspace?: string; data?: Record<string, unknown> };
          if (f.type === "workspace.instructions-changed" && typeof f.data?.workspace === "string") {
            opts.onInstructionsChanged?.({
              workspace: f.data.workspace,
              name: String(f.data.name),
              revision: Number(f.data.revision),
              deleted: f.data.deleted === true,
            });
            continue;
          }
          // `resync`: the hub cannot replay what was missed, so a change may be among it.
          if (f.type === "pack.skills-changed" || f.type === "resync") {
            opts.onPackSkillsChanged?.();
            // Called after the skills callback, so a caller can tell this from a change the hub announced.
            if (f.type === "resync") opts.onResync?.();
            continue;
          }
          let ev: Partial<ApprovedRequest> & { type?: string };
          if (f.type === "work.graduated" && typeof f.data?.itemId === "string") {
            // Typed (F7-7): an approved graduate request and a direct graduation both end here. `request.decided` for graduate is skipped for that reason.
            ev = { itemId: f.data.itemId, kind: "graduate", status: "approved", ...(f.workspace ? { domain: f.workspace } : {}) };
          } else if (f.type === "work.archived" && typeof f.data?.itemId === "string") {
            // Typed (F6: archived is a flag): the item was archived, by an approved request or directly. No request id; the key dedupes it against `request.decided`.
            ev = { itemId: f.data.itemId, kind: "archive", status: "approved", ...(f.workspace ? { domain: f.workspace } : {}) };
          } else if (
            f.type === "request.decided" &&
            f.data?.decision === "approved" &&
            typeof f.data.itemId === "string" &&
            (f.data.kind === "archive" || f.data.kind === "reassign")
          ) {
            ev = {
              requestId: String(f.data.requestId),
              itemId: f.data.itemId,
              kind: f.data.kind,
              status: "approved",
              ...(f.workspace ? { domain: f.workspace } : {}),
            };
          } else continue;
          const key =
            ev.kind === "graduate"
              ? `graduate:${ev.itemId}`
              : ev.kind === "archive" && !ev.requestId
                ? `archive:${ev.itemId}`
                : `request:${ev.requestId ?? `${ev.kind}:${ev.itemId}`}`;
          if (handled.has(key)) continue;
          handled.add(key);
          if (handled.size > 500) handled.delete(handled.values().next().value as string);
          try {
            await onApproved(ev as ApprovedRequest);
          } catch (e) {
            log(`approval ${ev.requestId ?? ev.itemId}: ${e instanceof Error ? e.message : String(e)}`);
          }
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
        ctl.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            r(undefined);
          },
          { once: true },
        );
      });
    }
  })();
  return () => ctl.abort();
}
