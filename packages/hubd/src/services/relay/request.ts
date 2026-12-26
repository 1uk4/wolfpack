import type { IncomingMessage, ServerResponse } from "node:http";
import {
  LINK_RELAY_CHUNK_BYTES,
  LINK_RELAY_MAX_BODY,
  LINK_RELAY_PAUSE_HIGH,
  LINK_RELAY_MAX_INFLIGHT,
  PROTOCOL_VERSION_HEADER,
  type LinkFrame,
} from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { RELAY_HARD_BUFFERED, COLLECT_MAX_BYTES, ERR_BODY_MAX, UPLOAD_PATH } from "./context.js";
import type { Pending, RelayCtx } from "./context.js";
import { envelope, answerWorkerError, answerReshaped, reshapeFor, DROP_REQ, DROP_RES } from "./errors.js";

export function createRequest(ctx: RelayCtx, deps: RequestDeps) {
  const { o, settings, stallMs, headTimeoutMs, hostCap, log, pending, perHost, bump } = ctx;

  function finish(id: string, p: Pending): void {
    if (p.done) return;
    p.done = true;
    p.up?.stop();
    clearTimeout(p.headTimer);
    clearTimeout(p.stallTimer);
    pending.delete(id);
    bump(p.hostId, -1);
  }

  /** Stop a request on our side and tell the worker. */
  function abort(id: string, p: Pending, fail?: () => void): void {
    if (p.done) return;
    finish(id, p);
    if (o.link.epoch(p.hostId) === p.epoch) o.link.sendToHost(p.hostId, { t: "cancel", id });
    fail?.();
  }

  function readBody(req: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      if (req.method === "GET" || req.method === "HEAD") {
        req.resume();
        return resolve(Buffer.alloc(0));
      }
      const declared = Number(req.headers["content-length"]);
      const tooBig = () => new HubError("invalid_request", `request body too large for the relay (limit ${LINK_RELAY_MAX_BODY} bytes)`);
      if (Number.isFinite(declared) && declared > LINK_RELAY_MAX_BODY) {
        req.resume();
        return reject(tooBig());
      }
      const chunks: Buffer[] = [];
      let size = 0;
      // One exit: clears the timer and removes every listener, whatever ended the read.
      const exit = (err: HubError | undefined, drain: boolean) => {
        clearTimeout(timer);
        req.off("data", onData);
        req.off("end", onEnd);
        req.off("error", onError);
        req.on("error", () => {}); // a late socket error must not be unhandled
        if (drain) req.resume();
        if (err) reject(err);
        else resolve(Buffer.concat(chunks));
      };
      const onData = (c: Buffer) => {
        size += c.length;
        if (size > LINK_RELAY_MAX_BODY) return exit(tooBig(), true);
        chunks.push(c);
      };
      const onEnd = () => exit(undefined, false);
      const onError = () => exit(new HubError("invalid_request", "request aborted"), false);
      const timer = setTimeout(() => exit(new HubError("invalid_request", "timed out reading the request body"), true), o.bodyTimeoutMs ?? 10_000);
      req.on("data", onData);
      req.once("end", onEnd);
      req.once("error", onError);
    });
  }

  const handle = (req: IncomingMessage, res: ServerResponse, wolf: string, path: string, body?: Buffer) => start(req, res, wolf, path, false, body);

  const handleThread = (req: IncomingMessage, res: ServerResponse, wolf: string, path: string, opts?: { stream?: boolean; body?: Buffer }) =>
    start(req, res, wolf, path, !!opts?.stream, opts?.body);

  async function start(req: IncomingMessage, res: ServerResponse, wolf: string, path: string, wantSse: boolean, preBody?: Buffer): Promise<void> {
    // Only origin-form paths cross the link (an absolute-form or `//host` target is never forwarded, whatever the worker does with it).
    if (!/^\/(?![/\\])[^\s\u0000-\u001f\u007f]*$/.test(path) || (req.url ?? "").startsWith("//") || !(req.url ?? "").startsWith("/")) {
      req.resume();
      throw new HubError("invalid_request", "request target must be origin-form");
    }
    let entry: { host?: string; status?: string };
    try {
      entry = o.registry.get("wolves", wolf) as { host?: string; status?: string };
    } catch {
      req.resume();
      throw new HubError("not_found", `unknown wolf: ${wolf.slice(0, 64)}`);
    }
    if (entry.status === "retired") {
      req.resume();
      throw new HubError("not_found", `wolf ${wolf.slice(0, 64)} is retired`);
    }
    const hostId = entry.host;
    // Fail at once (before reading any body) when the host cannot answer; the state is named.
    const presence = hostId ? o.link.presence(hostId) : "offline";
    const epoch = hostId ? o.link.epoch(hostId) : undefined;
    if (!hostId || presence !== "online" || epoch === undefined) {
      req.resume();
      const state = hostId ? presence : "offline";
      const why = hostId ? `host ${hostId} is ${state}` : "it has no connected host";
      return envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${state}: ${why}`, true, {
        presence: state,
        ...(hostId ? { host: hostId } : {}),
      });
    }
    if ((perHost.get(hostId) ?? 0) >= LINK_RELAY_MAX_INFLIGHT) {
      req.resume();
      return envelope(res, 503, "busy", `too many requests in flight to host ${hostId}`, true);
    }
    if (wantSse) return deps.attachThread(req, res, hostId, epoch, wolf, path);
    if (req.method === "POST" && UPLOAD_PATH.test(path)) {
      const declared = req.headers["content-length"] === undefined ? NaN : Number(req.headers["content-length"]);
      // Refused from the declared length before the machine hears of it.
      if (Number.isFinite(declared) && declared > settings.attachmentMaxBytes)
        return refuseUpload(req, res, `attachment over the ${settings.attachmentMaxBytes} byte limit`);
      if (o.link.relayBody(hostId)) {
        if (ctx.uploads >= settings.maxUploads) {
          req.resume();
          return envelope(res, 503, "busy", "too many uploads in progress", true);
        }
        return deps.streamUpload(req, res, hostId, epoch, wolf, path, Number.isFinite(declared) ? declared : undefined);
      }
      // An older machine cannot take a streamed body: only what fits the buffered relay path (<= LINK_RELAY_MAX_BODY) goes, whole.
      if (Number.isFinite(declared) && declared > LINK_RELAY_MAX_BODY) {
        req.resume();
        return envelope(
          res,
          503,
          "engine_error",
          `wolf ${wolf.slice(0, 64)}'s machine must be updated to take attachments over ${LINK_RELAY_MAX_BODY} bytes`,
          false,
          { host: hostId },
        );
      }
    }
    const body = preBody ?? (await readBody(req));
    // The link may have dropped while the body was read.
    if (o.link.presence(hostId) !== "online" || o.link.epoch(hostId) !== epoch) {
      const state = o.link.presence(hostId);
      return envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${state}: host ${hostId} is ${state}`, true, { presence: state, host: hostId });
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (DROP_REQ.has(k.toLowerCase()) || v === undefined) continue;
      headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
    }
    const id = `h-${ctx.nextId()}`;
    const p: Pending = { res, hostId, epoch, started: false, done: false, ...((req.method ?? "GET") === "GET" ? { reshape: reshapeFor(path) } : {}) };
    pending.set(id, p);
    bump(hostId, 1);
    // Client went away (or finished): stop the worker's work. `close` also fires after a normal end; abort() ignores a finished request.
    res.once("close", () => abort(id, p));
    p.headTimer = setTimeout(() => {
      log(`hubd: relay ${id} to ${hostId}: no response head in ${headTimeoutMs}ms; cancelling`);
      abort(id, p, () => envelope(res, 504, "machine_timeout", `wolf ${wolf.slice(0, 64)} did not answer in time`, true, { presence: "online", host: hostId }));
    }, headTimeoutMs);
    p.headTimer.unref();
    const sent = o.link.sendToHost(hostId, {
      t: "req",
      id,
      method: req.method ?? "GET",
      path,
      headers,
      wolf,
      ...(body.length ? { body: body.toString("base64") } : {}),
    });
    if (!sent) {
      finish(id, p);
      const state = o.link.presence(hostId);
      envelope(res, 503, "engine_error", `wolf ${wolf.slice(0, 64)} is ${state}: host ${hostId} is ${state}`, true, { presence: state, host: hostId });
    }
  }

  function refuseUpload(req: IncomingMessage, res: ServerResponse, message: string): void {
    req.resume();
    res.shouldKeepAlive = false;
    if (res.writableFinished) req.destroy();
    else res.once("finish", () => req.destroy());
    envelope(res, 413, "too_large", message, false);
  }

  /** Queue bytes on the client's response: hard caps, host cap, pause/resume and the stall timer. Every client write goes through here. */
  function writeToClient(id: string, p: Pending, hostId: string, buf: Buffer): void {
    const res = p.res;
    if (res.writableLength + buf.length > RELAY_HARD_BUFFERED) {
      log(`hubd: relay ${id} to ${hostId}: client too slow (${res.writableLength} bytes queued); cutting it off`);
      return abort(id, p, () => res.destroy());
    }
    // Host cap: cut the request holding the LARGEST buffer (the hog), not whichever chunk happened to cross the cap.
    for (;;) {
      let hostBuffered = buf.length;
      let big: [string, Pending] | undefined;
      for (const [qid, q] of pending) {
        if (q.hostId !== hostId) continue;
        hostBuffered += q.res.writableLength;
        if (!big || q.res.writableLength > big[1].res.writableLength) big = [qid, q];
      }
      if (hostBuffered <= hostCap || !big) break;
      log(`hubd: relay ${big[0]} to ${hostId}: host buffer cap exceeded; cutting off the largest (${big[1].res.writableLength} bytes queued)`);
      abort(big[0], big[1], () => big![1].res.destroy());
      if (big[0] === id) return;
    }
    if (!res.write(buf)) {
      armStall(id, p, hostId);
      if (!p.paused && res.writableLength > LINK_RELAY_PAUSE_HIGH) {
        p.paused = true; // one pause per paused state
        o.link.sendToHost(hostId, { t: "pause", id });
      }
      if (!p.drainWatch) {
        p.drainWatch = true;
        res.once("drain", () => {
          p.drainWatch = false;
          clearTimeout(p.stallTimer);
          p.stallTimer = undefined;
          resumePaused(id, p, hostId); // drain: the queue is empty (node flushes its buffered chunks in one batch, so there is no earlier reliable point)
        });
      }
    }
  }

  function onEndOrErr(f: Extract<LinkFrame, { t: "end" | "rerr" }>, p: Pending): void {
    const res = p.res;
    if (f.t === "end") {
      finish(f.id, p);
      if (!p.started) return envelope(res, 502, "engine_error", "worker ended the request without a response", true);
      if (p.err) return answerWorkerError(res, p.err);
      if (p.held) return answerReshaped(res, p.held, p.reshape!);
      return void res.end();
    }
    // rerr
    finish(f.id, p);
    if (p.err || p.held) return envelope(res, 502, "engine_error", `worker failed the request: ${f.code}`, true);
    if (!p.started)
      return envelope(res, 502, "engine_error", `worker failed the request: ${f.code}${f.message ? `: ${f.message.slice(0, 200)}` : ""}`, true, {
        code: f.code.slice(0, 40),
      });
    res.destroy();
  }

  /** One `resume` per paused state. */
  function resumePaused(id: string, p: Pending, hostId: string): void {
    if (!p.paused || p.done) return;
    p.paused = false;
    if (o.link.epoch(hostId) === p.epoch) o.link.sendToHost(hostId, { t: "resume", id });
  }

  /** No-progress timer: fires only if the client's socket moved no bytes over a whole window (slow-but-advancing readers survive). */
  function armStall(id: string, p: Pending, hostId: string): void {
    if (p.stallTimer) return;
    p.stallMark = p.res.socket?.bytesWritten ?? 0;
    p.stallTimer = setTimeout(function check() {
      p.stallTimer = undefined;
      if (p.done) return;
      const now = p.res.socket?.bytesWritten ?? 0;
      if (now > (p.stallMark ?? 0)) return armStall(id, p, hostId); // still draining
      log(`hubd: relay ${id} to ${hostId}: client not draining for ${stallMs}ms; cutting it off`);
      abort(id, p, () => p.res.destroy());
    }, stallMs);
    p.stallTimer.unref();
  }

  function tooBigChunk(id: string, p: Pending, hostId: string): void {
    log(`hubd: relay ${id} to ${hostId}: oversized chunk; failing the request`);
    abort(id, p, () => envelope(p.res, 502, "engine_error", "worker sent an oversized chunk", true));
  }

  /** The answer path of a plain relayed request: `res` head, `chunk` and `end`/`rerr` for the pending request of this host and epoch. */
  function onPendingFrame(hostId: string, epoch: number, f: Extract<LinkFrame, { t: "res" | "chunk" | "end" | "rerr" }>): void {
    const p = pending.get(f.id);
    // A frame for an unknown id (already cancelled/finished) or from another host's link is ignored: a worker can only answer its own requests.
    if (!p || p.hostId !== hostId || p.epoch !== epoch) return;
    const res = p.res;
    if (f.t === "res") {
      if (p.started) return;
      p.started = true;
      clearTimeout(p.headTimer);
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(f.headers)) if (!DROP_RES(k.toLowerCase()) && k.toLowerCase() !== PROTOCOL_VERSION_HEADER.toLowerCase()) out[k] = v;
      if (f.status >= 400) {
        // A worker's error answer is held until its end, then re-sent as the v1 envelope; its head is not sent yet.
        for (const k of Object.keys(out)) if (k.toLowerCase() === "content-type") delete out[k];
        p.err = { status: f.status, headers: out, chunks: [], size: 0 };
        return;
      }
      if (p.reshape) {
        for (const k of Object.keys(out)) if (k.toLowerCase() === "content-type") delete out[k];
        p.held = { status: f.status, headers: out, chunks: [], size: 0 };
        return;
      }
      try {
        res.writeHead(f.status, out);
        res.flushHeaders();
      } catch {
        abort(f.id, p, () => res.destroy());
      }
      return;
    }
    if (f.t === "chunk") {
      if (!p.started) return;
      // Bound the DECODED size for both encodings before decoding anything big (a held error body takes the same guard).
      const utf8 = f.enc === "utf8";
      if (f.data.length > (utf8 ? LINK_RELAY_CHUNK_BYTES : Math.ceil((LINK_RELAY_CHUNK_BYTES * 4) / 3) + 4)) return tooBigChunk(f.id, p, hostId);
      const buf = utf8 ? Buffer.from(f.data, "utf8") : Buffer.from(f.data, "base64");
      if (buf.length > LINK_RELAY_CHUNK_BYTES) return tooBigChunk(f.id, p, hostId);
      if (p.held) {
        p.held.size += buf.length;
        if (p.held.size > COLLECT_MAX_BYTES) return abort(f.id, p, () => envelope(res, 502, "engine_error", "worker answer too large to reshape", true));
        p.held.chunks.push(buf);
        return;
      }
      if (p.err) {
        // Held, not written to the client: nothing queues there, so no pause/resume credit is owed; the body past ERR_BODY_MAX is dropped.
        p.err.size += buf.length;
        if (p.err.size <= ERR_BODY_MAX) p.err.chunks.push(buf);
        return;
      }
      return writeToClient(f.id, p, hostId, buf);
    }
    return onEndOrErr(f, p);
  }

  return { handle, handleThread, onPendingFrame, finish, abort, refuseUpload };
}

/** What `start` hands a request to once placed: the thread stream path and the streamed upload path (set after those modules are built). */
export interface RequestDeps {
  attachThread(req: IncomingMessage, res: ServerResponse, hostId: string, epoch: number, wolf: string, path: string): void;
  streamUpload(req: IncomingMessage, res: ServerResponse, hostId: string, epoch: number, wolf: string, path: string, declared: number | undefined): void;
}
export type RequestFns = ReturnType<typeof createRequest>;
