/**
 * ThreadReplay: the per-turn replay buffer of one thread, its event sequence, its live SSE subscribers and the stream
 * handler (cursor resume, keepalive, snapshot). ThreadRuntime owns one and stamps/pushes every event through it.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { SSE_DONE, type Actor, type InFlightPartial, type ThreadDetail, type ThreadEvent } from "@wolfpack/protocol";
import type { ResyncDraft } from "@wolfpack/engine/turn";
import { eventJson } from "./fit-event.js";

const SYSTEM: Actor = { id: "wolfd", kind: "system" };

export type Sub = (ev: ThreadEvent) => void;

export type SnapshotPage = { since?: string; limit?: number; strip?: boolean };

/** What the replay needs to read from the thread around it. */
export interface ReplayView {
  readonly threadId: string;
  running(): { turnId: string } | null;
  detail(page?: SnapshotPage): ThreadDetail;
  /** The thread is closed: a resumed stream is answered and ended, never held. */
  closed?(): boolean;
}

/** Idle keepalive on the thread stream: a comment frame so proxies and idle guards keep the connection open. */
const THREAD_STREAM_KEEPALIVE_MS = 15_000;

export class ThreadReplay {
  private seq = 0;
  private buffer: ThreadEvent[] = [];
  private readonly subs = new Map<Sub, SnapshotPage>();
  /** Ends one served stream (sends [DONE], stops its keepalive); one per live subscriber. */
  private readonly enders = new Map<Sub, () => void>();
  /** Id of the last turn-end event: messages after it belong to the next turn. */
  private lastTurnEndId = 0;

  constructor(private readonly view: ReplayView) {}

  /** Id of the last event pushed. */
  get lastId(): number {
    return this.seq;
  }

  nextId(): number {
    return ++this.seq;
  }

  /** A turn starts: only the messages stored since the last turn ended (the owner's text that starts it) stay replayable. */
  beginTurn(): void {
    this.buffer = this.buffer.filter((e) => e.type === "message" && e.id > this.lastTurnEndId);
  }

  push(full: ThreadEvent): void {
    this.buffer.push(full);
    if (full.type === "turn-end") this.lastTurnEndId = full.id;
  }

  restate(text: Extract<ThreadEvent, { type: "text-delta" }>): void {
    const kept: ThreadEvent[] = this.buffer.filter((e) => e.type !== "text-delta" && e.type !== "thinking-delta");
    const at = kept.findIndex((e) => e.type === "turn-start") + 1;
    if (text.text) kept.splice(at, 0, text);
    this.seq++;
    this.buffer = kept.map((e) => ({ ...e, id: ++this.seq }));
  }

  /** The thread is closed or disposed: end every live stream with [DONE] and release its subscriber and keepalive. */
  close(): void {
    for (const [sub, end] of [...this.enders]) {
      this.subs.delete(sub);
      this.enders.delete(sub);
      end();
    }
    this.subs.clear();
  }

  /** Hand an event (or a snapshot) to every live subscriber. */
  broadcast(ev: ThreadEvent): void {
    for (const s of [...this.subs.keys()]) s(ev);
  }

  resnapshot(): void {
    for (const [s, page] of [...this.subs]) s(this.snapshot(page));
  }

  /**
   * A diverged retry: the buffered deltas of the current message are stale. Rewrite them in place (ids stay, so
   * replay keeps working): the earliest stale delta carries the authoritative text, the rest are blanked.
   */
  correct(c: NonNullable<ResyncDraft["correction"]>, emit: (draft: { type: "text-delta" | "thinking-delta"; turnId: string; text: string }) => void): void {
    const fix = (type: "text-delta" | "thinking-delta", stale: string, final: string) => {
      if (final === stale) return;
      const hit: ThreadEvent[] = [];
      let n = 0;
      for (let i = this.buffer.length - 1; i >= 0 && n < stale.length; i--) {
        const e = this.buffer[i];
        if (e.type === type && e.turnId === c.turnId) {
          hit.push(e);
          n += e.text.length;
        }
      }
      // Earliest stale delta carries the authoritative text (empty when the side shrank to nothing), the rest are blanked.
      hit.forEach((e, i) => {
        (e as { text: string }).text = i === hit.length - 1 ? final : "";
      });
      // Nothing stale was buffered for this side: the authoritative text has to be emitted as a new delta.
      if (hit.length === 0 && final !== "") emit({ type, turnId: c.turnId, text: final });
    };
    fix("text-delta", c.staleText, c.text);
    fix("thinking-delta", c.staleThinking, c.thinking);
  }

  inFlight(): InFlightPartial | undefined {
    const running = this.view.running();
    if (!running) return undefined;
    let text = "";
    let thinking = "";
    for (const e of this.buffer) {
      if (e.type === "text-delta") text += e.text;
      else if (e.type === "thinking-delta") thinking += e.text;
    }
    return { turnId: running.turnId, text, ...(thinking ? { thinking } : {}) };
  }

  snapshot(page?: SnapshotPage): ThreadEvent {
    const inFlight = this.inFlight();
    return {
      type: "snapshot",
      id: Math.max(this.seq, 1),
      threadId: this.view.threadId,
      at: new Date().toISOString(),
      actor: SYSTEM,
      upToId: this.seq,
      thread: this.view.detail(page),
      ...(inFlight ? { inFlight } : {}),
    };
  }

  /**
   * SSE ids are `<boot>:<seq>` (boot = the wolfd process epoch, as on the wolf activity stream). A cursor from another boot, or a
   * malformed one, is stale: the stream opens with a snapshot (the thread stream's resync) instead of replaying across a restart.
   * A bare number (the `lastEventId` of a transcript read) is taken as this boot's seq.
   */
  serve(req: IncomingMessage, res: ServerResponse, url: URL, boot: string): void {
    const from = resumeCursor(req, url, boot);
    const since = url.searchParams.get("since");
    const limit = Number(url.searchParams.get("limit"));
    const page: SnapshotPage = { ...(since ? { since } : {}), ...(limit > 0 ? { limit } : {}), strip: true };

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    const frame = (ev: ThreadEvent) => {
      const data = eventJson(ev);
      if (data !== undefined) res.write(`id: ${boot}:${ev.type === "snapshot" ? ev.upToId : ev.id}\ndata: ${data}\n\n`);
    };
    let ka: ReturnType<typeof setInterval> | undefined;
    const stopKa = () => {
      if (ka) clearInterval(ka);
      ka = undefined;
    };
    const done = () => {
      stopKa();
      res.write(`data: ${SSE_DONE}\n\n`);
      res.end();
    };

    let replay: ThreadEvent[];
    let snapshot: ThreadEvent | undefined;
    const firstId = this.buffer[0]?.id;
    if (from === undefined) {
      replay = [...this.buffer];
      // An idle thread has nothing buffered: send the snapshot so the client goes live instead of seeing a bare [DONE].
      if (replay.length === 0) snapshot = this.snapshot(page);
    } else {
      // The buffer covers ids [firstId, seq]. Resuming at firstId-1 or later is gap-free.
      const stale = from === "stale" || from > this.seq || (firstId === undefined ? from < this.seq : from < firstId - 1);
      if (stale) {
        replay = [];
        snapshot = this.snapshot(page);
      } else {
        replay = this.buffer.filter((e) => e.id > from);
      }
    }

    if (snapshot) frame(snapshot);
    for (const ev of replay) {
      frame(ev);
      if (ev.type === "turn-end") return done();
    }
    // A resume with nothing left to replay on an idle thread is held open for the next turn (the client would only reopen it);
    // a first open or a stale cursor got a snapshot above and ends as before.
    const held = from !== undefined && !snapshot && replay.length === 0 && !this.view.closed?.();
    if (!this.view.running() && !held) return done();

    res.flushHeaders(); // nothing written yet on a held stream: send the headers so the client sees it open
    const sub: Sub = (ev) => {
      frame(ev);
      if (ev.type === "turn-end") {
        this.subs.delete(sub);
        this.enders.delete(sub);
        done();
      }
    };
    this.subs.set(sub, page);
    this.enders.set(sub, () => {
      if (!res.destroyed && !res.writableEnded) done();
      else stopKa();
    });
    ka = setInterval(() => {
      if (res.destroyed || res.writableEnded) stopKa();
      else res.write(": ka\n\n");
    }, THREAD_STREAM_KEEPALIVE_MS);
    res.on("close", () => {
      stopKa();
      this.subs.delete(sub);
      this.enders.delete(sub);
    });
  }
}

/** `Last-Event-ID` header, else `?from=`: `<boot>:<seq>` or a bare seq. No cursor: undefined; another boot or malformed: "stale". */
function resumeCursor(req: IncomingMessage, url: URL, boot: string): number | "stale" | undefined {
  const raw = req.headers["last-event-id"] ?? url.searchParams.get("from");
  const rawStr = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!rawStr) return undefined;
  const m = /^(?:([0-9a-f]+):)?(\d+)$/.exec(rawStr);
  if (!m || (m[1] !== undefined && m[1] !== boot)) return "stale";
  return Number(m[2]);
}
