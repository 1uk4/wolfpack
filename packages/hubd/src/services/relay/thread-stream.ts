import type { IncomingMessage, ServerResponse } from "node:http";
import { StringDecoder } from "node:string_decoder";
import { parseThreadFrame, type LinkThreadFrame, LINK_RELAY_CHUNK_BYTES, PROTOCOL_VERSION_HEADER, type V1ErrorCode, type LinkFrame } from "@wolfpack/protocol";
import { createSseSplitter } from "./sse-splitter.js";
import { createThreadRing, parseCursor } from "./thread-ring.js";
import { SSE_BLOCK_MAX, ERR_BODY_MAX } from "./context.js";
import type { Sub, Upstream, RelayCtx } from "./context.js";
import { envelope, relayWorkerError, DROP_REQ, DROP_RES } from "./errors.js";

export function createThreadStream(ctx: RelayCtx) {
  const { o, settings, stallMs, headTimeoutMs, log, ups, upById, bump } = ctx;

  // ---- thread streams: one upstream per live thread, a resume ring, N subscribers
  /**
   * A GET /v1/threads/:id/stream. The first subscriber opens the upstream over the link (with its cursor, if it has one); later ones share it.
   * Attach decides, synchronously (so no frame can slip between replay and live):
   *  - cursor inside the ring: replay exactly the frames after it, then live;
   *  - no cursor or a cursor outside the ring: resync. If the ring starts with the machine's snapshot, that snapshot and the frames after it
   *    are the resync (replayed); otherwise the upstream is re-opened WITHOUT a cursor, so the machine sends a fresh snapshot (wolfd's own resync).
   *    Subscribers already attached receive that snapshot too; it is a baseline, not a duplicate.
   * Each subscriber also remembers its newest sent cursor and never gets an older frame again.
   */
  function attachThread(req: IncomingMessage, res: ServerResponse, hostId: string, epoch: number, wolf: string, path: string): void {
    req.resume();
    const u = new URL(path, "http://hub");
    const from = u.searchParams.get("from");
    u.searchParams.delete("from");
    const lastId = req.headers["last-event-id"];
    const cursor = (Array.isArray(lastId) ? lastId[0] : lastId) || from || undefined;
    const upPath = u.pathname + u.search;
    const key = `${hostId}\n${wolf}\n${upPath}`;
    const sub: Sub = { res, lastWrite: Date.now(), headSent: false, closed: false, backlogBytes: 0, backlogCap: 0, bigMax: 0 };
    let up = ups.get(key);
    const replay: string[] = [];
    if (!up) {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        const l = k.toLowerCase();
        if (DROP_REQ.has(l) || l === "last-event-id" || v === undefined) continue;
        headers[l] = Array.isArray(v) ? v.join(", ") : v;
      }
      up = {
        key,
        id: "",
        hostId,
        epoch,
        wolf,
        path: upPath,
        reqHeaders: headers,
        startCursor: cursor,
        subs: new Set(),
        ring: createThreadRing(settings.ringFrames),
        started: false,
        done: false,
      };
      ups.set(key, up);
      bump(hostId, 1);
      if (!sendUpstream(up, cursor)) return void failSubsOne(up, sub);
    } else {
      clearTimeout(up.idleTimer);
      up.idleTimer = undefined;
      if (up.ring.size() === 0) {
        if (cursor !== undefined && cursor !== up.startCursor) reopen(up);
        else if (cursor !== undefined) {
          sub.last = parseCursor(cursor);
          sub.lastCursor = cursor;
        }
      } else {
        const r = up.ring.since(cursor);
        if (r.kind === "replay")
          for (const f of r.frames) {
            replay.push(f.raw);
            sub.last = { boot: f.boot, seq: f.seq };
            sub.lastCursor = f.cursor;
          }
        else if (up.ring.startsWithSnapshot())
          for (const f of up.ring.all()) {
            replay.push(f.raw);
            sub.last = { boot: f.boot, seq: f.seq };
            sub.lastCursor = f.cursor;
          }
        else reopen(up);
        if (r.kind === "replay" && !replay.length) {
          sub.last = parseCursor(cursor);
          sub.lastCursor = cursor;
        }
      }
    }
    if (up.startCursor !== undefined && !sub.last && up.id && !up.started) {
      sub.last = parseCursor(up.startCursor);
      sub.lastCursor = up.startCursor;
    }
    const target = up;
    res.once("close", () => dropSub(target, sub));
    target.subs.add(sub);
    if (target.started && target.sse) {
      sendHead(target, sub);
      replaySub(
        target,
        sub,
        replay.map((raw) => `${raw}\n\n`),
      );
    }
  }

  function sendUpstream(up: Upstream, cursor: string | undefined): boolean {
    up.id = `h-${ctx.nextId()}`;
    upById.set(up.id, up);
    const headers = { ...up.reqHeaders, ...(cursor ? { "last-event-id": cursor } : {}) };
    clearTimeout(up.headTimer);
    up.headTimer = setTimeout(() => {
      log(`hubd: relay ${up.id} to ${up.hostId}: no thread stream head in ${headTimeoutMs}ms; cancelling`);
      failSubs(up, 504, "machine_timeout", `wolf ${up.wolf.slice(0, 64)} did not answer in time`, true);
    }, headTimeoutMs);
    up.headTimer.unref();
    return o.link.sendToHost(up.hostId, { t: "req", id: up.id, method: "GET", path: up.path, headers, wolf: up.wolf });
  }

  /** Re-open the upstream without a cursor: the machine answers with a fresh snapshot. The ring restarts from it. */
  function reopen(up: Upstream): void {
    upById.delete(up.id);
    if (o.link.epoch(up.hostId) === up.epoch) o.link.sendToHost(up.hostId, { t: "cancel", id: up.id });
    up.ring.clear();
    up.started = false;
    up.sse = undefined;
    up.err = undefined;
    up.startCursor = undefined;
    if (!sendUpstream(up, undefined)) failSubs(up, 503, "engine_error", `host ${up.hostId} is ${o.link.presence(up.hostId)}`, true);
  }

  function failSubsOne(up: Upstream, sub: Sub): void {
    up.subs.add(sub);
    failSubs(up, 503, "engine_error", `host ${up.hostId} is ${o.link.presence(up.hostId)}`, true);
  }

  /** Stop the upstream and tell every subscriber: before its head a status envelope, after it an SSE error frame then close. */
  function failSubs(up: Upstream, status: number, code: V1ErrorCode, message: string, cancel = false): void {
    const subs = [...up.subs];
    closeUp(up, cancel);
    for (const sub of subs) {
      if (sub.closed) continue;
      if (!sub.headSent) {
        closeSub(sub);
        envelope(sub.res, status, code, message, true, { presence: o.link.presence(up.hostId), host: up.hostId });
      } else {
        closeSub(sub);
        sub.res.end(`data: ${JSON.stringify({ type: "error", code, message })}\n\n`);
      }
    }
  }

  function closeUp(up: Upstream, cancel: boolean): void {
    if (up.done) return;
    up.done = true;
    clearTimeout(up.headTimer);
    clearTimeout(up.idleTimer);
    if (ups.get(up.key) === up) ups.delete(up.key);
    upById.delete(up.id);
    bump(up.hostId, -1);
    if (cancel && o.link.epoch(up.hostId) === up.epoch) o.link.sendToHost(up.hostId, { t: "cancel", id: up.id });
  }

  function closeSub(sub: Sub): void {
    sub.closed = true;
    clearTimeout(sub.pingTimer);
    clearTimeout(sub.stallTimer);
  }

  /** A subscriber went away (client closed, stalled): only it is removed. The last one leaving starts the idle close of the upstream. */
  function dropSub(up: Upstream, sub: Sub, destroy = false): void {
    if (sub.closed && !destroy) return;
    closeSub(sub);
    up.subs.delete(sub);
    if (destroy) sub.res.destroy();
    if (up.subs.size === 0 && !up.done && !up.idleTimer) {
      up.idleTimer = setTimeout(() => closeUp(up, true), settings.idleCloseMs);
      up.idleTimer.unref();
    }
  }

  function sendHead(up: Upstream, sub: Sub): void {
    if (sub.headSent || sub.closed) return;
    sub.headSent = true;
    try {
      sub.res.writeHead(200, { ...up.headers, "Content-Type": "text/event-stream" });
      sub.res.flushHeaders();
    } catch {
      return dropSub(up, sub, true);
    }
    schedulePing(up, sub);
  }

  /** One write per subscriber: stalled (too many bytes queued, or no drain within stallMs) means this subscriber alone is destroyed; it resumes by cursor. */
  function writeSub(up: Upstream, sub: Sub, text: string): void {
    if (sub.closed) return;
    const res = sub.res;
    if (sub.backlog?.length) {
      // A replay is still draining: later frames queue behind it (order), bounded by the replay size plus stallBytes.
      sub.backlog.push(text);
      sub.backlogBytes += text.length;
      if (sub.backlogBytes > sub.backlogCap) {
        log(`hubd: relay ${up.id} to ${up.hostId}: thread client too far behind its replay; closing it`);
        dropSub(up, sub, true);
      }
      return;
    }
    sub.lastWrite = Date.now();
    // Judge the backlog the client already had BEFORE this frame: one large frame (a long thread's snapshot) must not trip the rule by itself.
    // A reader that never drains it is still cut by the no-progress timer (armStallSub).
    const queuedBefore = res.writableLength;
    if (queuedBefore > settings.stallBytes + sub.bigMax) {
      log(`hubd: relay ${up.id} to ${up.hostId}: thread client stalled (${queuedBefore} bytes queued); closing it`);
      return dropSub(up, sub, true);
    }
    noteBig(sub, text);
    const ok = res.write(text);
    if (!ok) armStallSub(up, sub);
  }

  /**
   * A frame larger than stallBytes (a long thread's snapshot) is not a stall by itself: the frames right behind it find it still queued.
   * The largest such frame since the last drain is allowed on top of stallBytes, so repeated big frames to a client that does not drain are
   * cut by size. Bounded: a block is at most SSE_BLOCK_MAX plus one link chunk (upChunk rejects an unfinished block over SSE_BLOCK_MAX; no other frame cap).
   * Assumes write() of a big frame returns false (stallBytes > the socket highWaterMark), so "drain" fires and resets it.
   * A slow client that never fully drains keeps bigMax high; that is bounded and armStallSub still cuts it. writeSub and pumpSub both call it.
   */
  function noteBig(sub: Sub, text: string): void {
    const bytes = Buffer.byteLength(text);
    if (bytes <= settings.stallBytes) return;
    if (!sub.bigMax) sub.res.once("drain", () => (sub.bigMax = 0));
    sub.bigMax = Math.max(sub.bigMax, bytes);
  }

  function armStallSub(up: Upstream, sub: Sub): void {
    if (sub.stallTimer) return;
    const res = sub.res;
    sub.stallTimer = setTimeout(() => {
      sub.stallTimer = undefined;
      if (sub.closed || !res.writableNeedDrain) return;
      log(`hubd: relay ${up.id} to ${up.hostId}: thread client not draining for ${stallMs}ms; closing it`);
      dropSub(up, sub, true);
    }, stallMs);
    sub.stallTimer.unref();
    res.once("drain", () => {
      clearTimeout(sub.stallTimer);
      sub.stallTimer = undefined;
    });
  }

  /** Replay frames go out as the client drains (never more than stallBytes queued), so a long replay is not mistaken for a stall. */
  function replaySub(up: Upstream, sub: Sub, texts: string[]): void {
    if (!texts.length) return;
    sub.backlog = texts.slice();
    sub.backlogBytes = texts.reduce((a, t) => a + t.length, 0);
    sub.backlogCap = sub.backlogBytes + settings.stallBytes;
    pumpSub(up, sub);
  }

  function pumpSub(up: Upstream, sub: Sub): void {
    if (sub.closed || !sub.backlog) return;
    const res = sub.res;
    sub.lastWrite = Date.now();
    while (sub.backlog.length && res.writableLength <= settings.stallBytes) {
      const t = sub.backlog.shift()!;
      sub.backlogBytes -= t.length;
      noteBig(sub, t);
      if (!res.write(t)) armStallSub(up, sub);
    }
    if (sub.backlog.length) res.once("drain", () => pumpSub(up, sub));
  }

  /** Ping an idle stream every pingMs (measured from its last write): an id-only frame carrying its latest cursor, a comment before any cursor. */
  function schedulePing(up: Upstream, sub: Sub): void {
    const wait = Math.max(1, sub.lastWrite + settings.pingMs - Date.now());
    sub.pingTimer = setTimeout(() => {
      if (sub.closed) return;
      if (Date.now() - sub.lastWrite >= settings.pingMs) writeSub(up, sub, sub.lastCursor ? `id: ${sub.lastCursor}\n\n` : ": ping\n\n");
      if (!sub.closed) schedulePing(up, sub);
    }, wait);
    sub.pingTimer.unref();
  }

  function onUpstreamFrame(up: Upstream, hostId: string, epoch: number, f: Extract<LinkFrame, { t: "res" | "chunk" | "end" | "rerr" }>): void {
    if (up.hostId !== hostId || up.epoch !== epoch || up.done) return;
    if (f.t === "res") {
      if (up.started) return;
      up.started = true;
      clearTimeout(up.headTimer);
      const ct = Object.entries(f.headers).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
      if (f.status === 200 && /text\/event-stream/i.test(ct)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(f.headers)) if (!DROP_RES(k.toLowerCase()) && k.toLowerCase() !== PROTOCOL_VERSION_HEADER.toLowerCase()) out[k] = v;
        up.headers = out;
        up.sse = { split: createSseSplitter(), decoder: new StringDecoder("utf8") };
        for (const sub of [...up.subs]) sendHead(up, sub);
      } else up.err = { status: f.status, type: ct || "application/json", chunks: [], size: 0 };
      return;
    }
    if (f.t === "chunk") {
      if (!up.started) return;
      const utf8 = f.enc === "utf8";
      if (f.data.length > (utf8 ? LINK_RELAY_CHUNK_BYTES : Math.ceil((LINK_RELAY_CHUNK_BYTES * 4) / 3) + 4)) return rejectUpstream(up, "oversized chunk");
      const buf = utf8 ? Buffer.from(f.data, "utf8") : Buffer.from(f.data, "base64");
      if (buf.length > LINK_RELAY_CHUNK_BYTES) return rejectUpstream(up, "oversized chunk");
      if (up.err) {
        up.err.size += buf.length;
        if (up.err.size <= ERR_BODY_MAX) up.err.chunks.push(buf);
        return;
      }
      return upChunk(up, buf);
    }
    if (f.t === "rerr") return failSubs(up, 502, "engine_error", `worker failed the request: ${f.code}${f.message ? `: ${f.message.slice(0, 200)}` : ""}`);
    // end
    if (up.err) {
      // An error body past the cap would be cut into invalid JSON: answer a plain 502 instead.
      if (up.err.size > ERR_BODY_MAX)
        return failSubs(up, 502, "engine_error", `worker answered ${up.err.status} with an error body over ${ERR_BODY_MAX} bytes`);
      const errBody = Buffer.concat(up.err.chunks);
      const { status } = up.err;
      const subs = [...up.subs];
      closeUp(up, false);
      let parsed: unknown;
      try {
        parsed = JSON.parse(errBody.toString("utf8"));
      } catch {
        parsed = undefined;
      }
      for (const sub of subs) {
        closeSub(sub);
        if (sub.headSent) sub.res.destroy();
        else relayWorkerError(sub.res, status, parsed);
      }
      return;
    }
    if (!up.started) return failSubs(up, 502, "engine_error", "worker ended the request without a response");
    // The machine closed a healthy stream: end the clients cleanly; each reconnects with its cursor.
    const subs = [...up.subs];
    closeUp(up, false);
    for (const sub of subs) {
      closeSub(sub);
      sub.res.end();
    }
  }

  function rejectUpstream(up: Upstream, why: string): void {
    log(`hubd: relay ${up.id} to ${up.hostId}: ${why}; ending the stream`);
    failSubs(up, 502, "engine_error", `worker sent an invalid thread stream: ${why}`, true);
  }

  /**
   * Split the machine's SSE text into blocks, parse each with the protocol parser, keep it in the ring and fan it out.
   * A malformed block (bad cursor, no type, not JSON) or an unfinished block over SSE_BLOCK_MAX ends the stream and cancels it on the machine.
   * Comment-only blocks (`: ka`) pass through untouched and are not kept.
   */
  function upChunk(up: Upstream, buf: Buffer): void {
    const sse = up.sse!;
    for (const block of sse.split.push(sse.decoder.write(buf))) {
      if (block.split(/\r?\n/).every((l) => l === "" || l.startsWith(":"))) {
        for (const sub of [...up.subs]) writeSub(up, sub, `${block}\n\n`);
        continue;
      }
      const parsed = parseThreadFrame(block);
      if (!parsed.ok) return rejectUpstream(up, `malformed thread frame (${parsed.reason})`);
      if (parsed.frame.kind !== "done" && o.onThreadEvent) {
        const d = (parsed.frame as { data?: { type?: unknown; threadId?: unknown } }).data;
        if (d && typeof d.type === "string" && typeof d.threadId === "string") {
          try {
            o.onThreadEvent(up.wolf, d.threadId, d.type);
          } catch {
            /* observer only */
          }
        }
      }
      fanOut(up, parsed.frame, block);
      if (up.done) return;
    }
    if (sse.split.pending() > SSE_BLOCK_MAX) rejectUpstream(up, "unfinished block too large");
  }

  function fanOut(up: Upstream, frame: LinkThreadFrame, raw: string): void {
    const text = `${raw}\n\n`;
    if (frame.kind === "done") {
      const subs = [...up.subs];
      closeUp(up, false);
      for (const sub of subs) {
        writeSub(up, sub, text);
        closeSub(sub);
        sub.res.end();
      }
      return;
    }
    const c = parseCursor(frame.cursor)!;
    up.ring.push({ cursor: frame.cursor!, kind: frame.kind, raw });
    for (const sub of [...up.subs]) {
      if (frame.kind !== "snapshot" && sub.last && sub.last.boot === c.boot && c.seq <= sub.last.seq) continue;
      sub.last = c;
      sub.lastCursor = frame.cursor;
      writeSub(up, sub, text);
    }
  }

  return { attachThread, onUpstreamFrame, failSubs };
}
