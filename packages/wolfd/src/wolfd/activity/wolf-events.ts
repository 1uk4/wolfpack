/**
 * The wolf-wide activity stream: thread-status and card events of every thread, with its own id space and a bounded replay buffer.
 */
import { randomUUID } from "node:crypto";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { type WolfEvent } from "@wolfpack/protocol";
import { ActivityTap } from "./activity-tap.js";
import { ThreadRuntime, type WolfEventDraft } from "../threads/thread.js";

const WOLF_EVENT_BUFFER = 256;
export const STREAM_KEEPALIVE_MS = 20_000;
export const STREAM_MAX_BUFFER = 1_000_000;

export interface WolfEventsDeps {
  name: string;
  threads: Map<string, ThreadRuntime>;
  dormant(): ReadonlyMap<string, { closed: boolean }>;
  tap: ActivityTap | undefined;
}

export class WolfEvents {
  /** Per-process epoch in the SSE id (`<boot>:<seq>`): a cursor from another process is stale, whatever its number. */
  readonly boot = randomUUID().slice(0, 8);
  /** Starts at 1: a baseline carries the current cursor as its id, and ids are positive. */
  private seq = 1;
  private buffer: WolfEvent[] = [];
  private readonly subs = new Set<(ev: WolfEvent) => void>();

  constructor(private readonly d: WolfEventsDeps) {}

  emit(draft: WolfEventDraft): void {
    this.d.tap?.onWolfEvent(draft as { type: string });
    const full = { ...draft, id: ++this.seq, wolf: this.d.name, at: new Date().toISOString() } as WolfEvent;
    this.buffer.push(full);
    if (this.buffer.length > WOLF_EVENT_BUFFER) this.buffer.shift();
    for (const s of [...this.subs]) s(full);
  }

  /**
   * Wolf activity (thread status + card changes). Fresh connection: a baseline of the current state, then live. With a
   * cursor: the buffered events after it, or `resync` + baseline when the buffer cannot cover it. Open until the client goes.
   */
  activityStream(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const raw = req.headers["last-event-id"] ?? url.searchParams.get("from");
    const rawStr = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    // A cursor is `<boot>:<seq>`. Absent: fresh. Anything else (other boot, malformed) is stale.
    let from: number | "stale" | undefined;
    if (rawStr) {
      const m = /^([0-9a-f]+):(\d+)$/.exec(rawStr);
      from = m && m[1] === this.boot ? Number(m[2]) : "stale";
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    const frame = (ev: WolfEvent) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.writableLength > STREAM_MAX_BUFFER) return void res.destroy();
      res.write(`id: ${this.boot}:${ev.id}\ndata: ${JSON.stringify(ev)}\n\n`);
    };
    // Baseline events carry the current cursor as their id: resuming from one is gap-free.
    const baseline = (): WolfEvent[] => {
      const id = this.seq;
      const at = new Date().toISOString();
      return [
        ...[...this.d.threads.values()].map((t): WolfEvent => ({
          type: "thread-status",
          id,
          wolf: this.d.name,
          at,
          threadId: t.summary.id,
          status: t.status(),
        })),
        ...[...this.d.dormant().keys()].map((threadId): WolfEvent => ({ type: "thread-status", id, wolf: this.d.name, at, threadId, status: "idle" })),
        ...[...this.d.threads.values()]
          .flatMap((t) => t.cards.pendingAll())
          .map((card): WolfEvent => ({ type: "card-pending", id, wolf: this.d.name, at, card })),
      ];
    };
    const firstId = this.buffer[0]?.id;
    let replay: WolfEvent[];
    if (from === undefined) replay = baseline();
    else {
      const cursor = from === "stale" ? undefined : from;
      const stale = cursor === undefined || cursor > this.seq || (firstId === undefined ? cursor < this.seq : cursor < firstId - 1);
      replay = stale
        ? [{ type: "resync", id: this.seq, wolf: this.d.name, at: new Date().toISOString() }, ...baseline()]
        : this.buffer.filter((e) => e.id > cursor);
    }
    for (const ev of replay) frame(ev);
    // Subscribed in the same tick as the replay was written: no event falls between.
    this.subs.add(frame);
    res.write(": connected\n\n");
    const gone = () => {
      clearInterval(ka);
      this.subs.delete(frame);
    };
    const ka = setInterval(() => (res.destroyed || res.writableEnded ? gone() : res.write(": ka\n\n")), STREAM_KEEPALIVE_MS);
    ka.unref();
    req.on("close", gone);
    res.on("close", gone);
  }
}
