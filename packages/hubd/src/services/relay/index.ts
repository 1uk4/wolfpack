/**
 * Console relay: the hub tunnels a console's wolf-scoped /v1 request to the host that owns the wolf, over that host's link, and streams
 * the answer back. One socket carries many requests (ids `h-<n>`): `req` out; `res` (head), `chunk`* (base64 body) and `end`, or `rerr`, back.
 *
 * - Routing: wolf NAME (the :name path segment; ids stay internal) -> registry host -> live link. A wolf that is unknown/retired is 404; a host that is not `online` (asleep, offline, or
 *   no wolf host) fails AT ONCE with 503 and a message + `details.presence` naming the state. Nothing is queued.
 * - Cancel: the HTTP client going away sends `cancel` to the worker. A dropped/replaced link fails every in-flight request of that link
 *   (503 before the head; the response is destroyed after it, so a stream ends like a lost connection).
 * - Backpressure: per-request `pause`/`resume` frames (above LINK_RELAY_PAUSE_HIGH queued on the client's response); a worker that ignores
 *   pause is cut off at the hard caps below. A client whose socket makes no progress for the stall window is cut off too.
 * - A `res` head must arrive within `headTimeoutMs` (default 30s): else 504 and `cancel`.
 * The caller (server.ts) authenticates and refuses worker tokens before calling `handle`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { envelope } from "./errors.js";
import type { LinkFrame } from "@wolfpack/protocol";
import { createCtx, type RelayOptions } from "./context.js";
import { createCollect } from "./collect.js";
import { createRequest, type RequestDeps } from "./request.js";
import { createThreadStream } from "./thread-stream.js";
import { createUpload } from "./upload.js";

export interface Relay {
  /** `path` is pathname+search of the URL the caller routed on; it is what crosses the link. */
  handle(req: IncomingMessage, res: ServerResponse, wolf: string, path: string, body?: Buffer): Promise<void>;
  /**
   * The frame-aware path for /v1/threads routes: same placement and presence rules as `handle`; with `stream` a 200 SSE answer is split into
   * blocks and each is parsed as a thread frame before it reaches the client (a malformed one ends the stream).
   */
  handleThread(
    req: IncomingMessage,
    res: ServerResponse,
    wolf: string,
    path: string,
    opts?: { stream?: boolean; /** A body the caller already read and validated; sent instead of reading `req`. */ body?: Buffer },
  ): Promise<void>;
  /** Cross-wolf GET /v1/threads: asks every wolf on an online host concurrently, merges, and reports the others from presence. */
  listThreads(res: ServerResponse, search: URLSearchParams): Promise<void>;
  /**
   * The same bounded fan-out for the hub's own reads (needs-you): GET each of `paths(wolf)` from every wolf on an online host. A wolf answers when all
   * its paths answer 200 with JSON; otherwise it is `unavailable`. `wolves` lists every non-retired wolf in the registry.
   */
  readWolves(
    paths: (wolf: string) => string[],
    opts?: { deadlineMs?: number },
  ): Promise<{ answers: Map<string, unknown[]>; unavailable: string[]; wolves: string[] }>;
  onFrame(hostId: string, epoch: number, f: LinkFrame): void;
  onDown(hostId: string, epoch: number, dead?: boolean): void;
  inflight(): number;
}

export function createRelay(o: RelayOptions): Relay {
  const ctx = createCtx(o);
  const { pending, collectors, upById, ups } = ctx;
  const deps = {} as RequestDeps;
  const request = createRequest(ctx, deps);
  const upload = createUpload(ctx, request);
  const threads = createThreadStream(ctx);
  const collect = createCollect(ctx);
  deps.attachThread = threads.attachThread;
  deps.streamUpload = upload.streamUpload;
  const { finish, onPendingFrame } = request;
  const { failSubs, onUpstreamFrame } = threads;
  const { onCollectFrame } = collect;

  /** `dead`: the link was dropped for missing its heartbeats (pongs). A request still waiting for its head then times out (504 machine_timeout); a clean close stays 503. */
  function onDown(hostId: string, epoch: number, dead = false): void {
    for (const up of [...ups.values()]) {
      if (up.hostId !== hostId || up.epoch !== epoch) continue;
      failSubs(
        up,
        dead ? 504 : 503,
        dead ? "machine_timeout" : "engine_error",
        dead ? `host ${hostId} stopped answering (missed heartbeats)` : `the link to host ${hostId} dropped`,
      );
    }
    for (const c of collectors.values()) {
      if (c.hostId !== hostId || c.epoch !== epoch) continue;
      c.settle({ ok: false, code: dead ? "machine_timeout" : "offline", message: `the link to host ${hostId} dropped` });
    }
    for (const [id, p] of [...pending]) {
      if (p.hostId !== hostId || p.epoch !== epoch) continue;
      finish(id, p);
      if (dead && !p.started)
        envelope(p.res, 504, "machine_timeout", `host ${hostId} stopped answering (missed heartbeats)`, true, {
          presence: o.link.presence(hostId),
          host: hostId,
        });
      else
        envelope(p.res, 503, "engine_error", `the link to host ${hostId} dropped while the request was in flight`, true, {
          presence: o.link.presence(hostId),
          host: hostId,
        });
    }
  }

  function onFrame(hostId: string, epoch: number, f: LinkFrame): void {
    if (f.t === "pause" || f.t === "resume") {
      const q = pending.get(f.id);
      if (q?.up && q.hostId === hostId && q.epoch === epoch) q.up.setMachinePaused(f.t === "pause");
      return;
    }
    if (f.t !== "res" && f.t !== "chunk" && f.t !== "end" && f.t !== "rerr") return;
    if (collectors.has(f.id)) return onCollectFrame(hostId, epoch, f);
    const up = upById.get(f.id);
    if (up) return onUpstreamFrame(up, hostId, epoch, f);
    return onPendingFrame(hostId, epoch, f);
  }

  return {
    handle: request.handle,
    handleThread: request.handleThread,
    listThreads: collect.listThreads,
    readWolves: collect.readWolves,
    onFrame,
    onDown,
    inflight: () => pending.size + collectors.size + upById.size,
  };
}
