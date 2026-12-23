import type { IncomingMessage, ServerResponse } from "node:http";
import { LINK_RELAY_CHUNK_BYTES } from "@wolfpack/protocol";
import { UPLOAD_HIGH, UPLOAD_LOW } from "./context.js";
import type { Pending, RelayCtx } from "./context.js";
import { envelope, DROP_REQ } from "./errors.js";
import type { RequestFns } from "./request.js";

export function createUpload(ctx: RelayCtx, fns: Pick<RequestFns, "finish" | "abort" | "refuseUpload">) {
  const { finish, abort, refuseUpload } = fns;
  const { o, settings, headTimeoutMs, log, pending, bump } = ctx;

  /** One shared fallback timer for held uploads whose socket backlog is not cleared by their own flush callbacks (another upload's frames queued behind). Backs off 5 -> 100 ms. */
  const flushWaiters = new Set<() => void>();

  let flushTimer: NodeJS.Timeout | undefined;

  let flushDelay = 5;

  function waitForFlush(fn: () => void): void {
    flushWaiters.add(fn);
    if (flushTimer) return;
    flushTimer = setTimeout(function tick() {
      flushTimer = undefined;
      const fns = [...flushWaiters];
      flushWaiters.clear();
      for (const f of fns) f();
      if (flushWaiters.size) {
        flushDelay = Math.min(100, flushDelay * 2);
        flushTimer = setTimeout(tick, flushDelay);
        flushTimer.unref();
      } else flushDelay = 5;
    }, flushDelay);
    flushTimer.unref();
  }

  /**
   * Upload without buffering: `req` (streamBody) then the client's body as `chunk` frames (<= LINK_RELAY_CHUNK_BYTES each) and `end`.
   * The client's body is held (not read) while the machine's socket has UPLOAD_HIGH bytes unflushed or the machine sent `pause`; it resumes from the
   * flush callback of the frames sent (below UPLOAD_LOW), with one shared backed-off timer as fallback.
   * Timers: while the hub is reading, a silent client is cut after uploadIdleMs (408); the machine's head timer runs only once the body is complete
   * or the hub is held on the machine's socket backlog, and never while the machine's `pause` is outstanding (504 is for the machine alone).
   * Over the limit mid-stream (no/false Content-Length): `cancel` to the machine, 413 to the client, reading stops.
   */
  function streamUpload(
    req: IncomingMessage,
    res: ServerResponse,
    hostId: string,
    epoch: number,
    wolf: string,
    path: string,
    declared: number | undefined,
  ): void {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (DROP_REQ.has(k.toLowerCase()) || v === undefined) continue;
      headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
    }
    const id = `h-${ctx.nextId()}`;
    const p: Pending = { res, hostId, epoch, started: false, done: false };
    pending.set(id, p);
    bump(hostId, 1);
    ctx.uploads++;
    let total = 0;
    let seq = 0;
    let machinePaused = false;
    let heldOnBacklog = false;
    let complete = false;
    let idleTimer: NodeJS.Timeout | undefined;
    const armHead = () => {
      clearTimeout(p.headTimer);
      p.headTimer = undefined;
      if (p.started || p.done || machinePaused || !(complete || heldOnBacklog)) return;
      p.headTimer = setTimeout(() => {
        log(`hubd: relay ${id} to ${hostId}: no progress in ${headTimeoutMs}ms; cancelling`);
        abort(id, p, () =>
          envelope(res, 504, "machine_timeout", `wolf ${wolf.slice(0, 64)} did not answer in time`, true, { presence: "online", host: hostId }),
        );
      }, headTimeoutMs);
      p.headTimer.unref();
    };
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = undefined;
      if (p.done || complete || machinePaused || heldOnBacklog) return;
      idleTimer = setTimeout(() => {
        log(`hubd: relay ${id} to ${hostId}: client sent nothing in ${settings.uploadIdleMs}ms; cancelling`);
        abort(id, p, () => envelope(res, 408, "request_timeout", "the upload stalled: no data from the client", true));
      }, settings.uploadIdleMs);
      idleTimer.unref();
    };
    const pump = () => {
      if (p.done || complete) return;
      flushWaiters.delete(pump);
      heldOnBacklog = false;
      if (machinePaused) req.pause();
      else if (o.link.buffered(hostId) > (req.isPaused() ? UPLOAD_LOW : UPLOAD_HIGH)) {
        req.pause();
        heldOnBacklog = true;
        waitForFlush(pump);
      } else req.resume();
      armIdle();
    };
    const flushed = () => {
      if (p.done) return;
      pump();
      armHead(); // the socket moved: progress, so the machine's clock restarts
    };
    const onData = (c: Buffer) => {
      if (p.done) return;
      total += c.length;
      if (total > settings.attachmentMaxBytes)
        return abort(id, p, () => refuseUpload(req, res, `attachment over the ${settings.attachmentMaxBytes} byte limit`));
      for (let i = 0; i < c.length; i += LINK_RELAY_CHUNK_BYTES) {
        const part = c.subarray(i, i + LINK_RELAY_CHUNK_BYTES);
        if (!o.link.sendToHost(hostId, { t: "chunk", id, seq: seq++, enc: "b64", data: part.toString("base64") }, flushed))
          return abort(id, p, () => envelope(res, 503, "engine_error", `host ${hostId} went away`, true));
      }
      pump();
      armHead();
    };
    const onEnd = () => {
      if (p.done) return;
      complete = true;
      clearTimeout(idleTimer);
      if (declared !== undefined && total !== declared)
        return abort(id, p, () => envelope(res, 400, "invalid_request", "request body shorter than its Content-Length", false));
      o.link.sendToHost(hostId, { t: "end", id });
      armHead();
    };
    const onGone = () => abort(id, p); // client aborted or errored mid-body: cancel
    p.up = {
      setMachinePaused: (on) => {
        machinePaused = on;
        pump();
        armIdle();
        armHead();
      },
      stop: () => {
        ctx.uploads--;
        clearTimeout(idleTimer);
        flushWaiters.delete(pump);
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onGone);
        req.off("aborted", onGone);
        if (complete) return;
        // Early answer or cut-off with body left: discard the rest and drop the connection once the answer is out.
        req.on("error", () => {});
        req.resume();
        res.shouldKeepAlive = false;
        if (res.writableFinished) req.destroy();
        else res.once("finish", () => req.destroy());
      },
    };
    res.once("close", () => abort(id, p));
    armIdle();
    const sent = o.link.sendToHost(hostId, {
      t: "req",
      id,
      method: "POST",
      path,
      headers,
      wolf,
      streamBody: true,
      ...(declared !== undefined ? { contentLength: declared } : {}),
    });
    if (!sent) {
      finish(id, p);
      return envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${o.link.presence(hostId)}`, true, { host: hostId });
    }
    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onGone);
    req.once("aborted", onGone);
  }

  return { streamUpload };
}
