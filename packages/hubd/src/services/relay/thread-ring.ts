/**
 * Per-thread resume ring (F15): the last `size` thread frames the hub received from the machine, keyed by the machine's own cursor
 * `<boot>:<seq>`. Frames are stored as received (raw SSE block included) and never renumbered. Pure: no I/O, no timers.
 *
 * - `since(cursor)`: a cursor that is a frame in the ring (or the frame just evicted from its front) replays exactly the frames after it;
 *   anything else (older, ahead, another boot, malformed, none, empty ring) is `resync`.
 * - A new boot, or a seq that does not advance, clears the ring (the old frames cannot be continued). A snapshot restarts it: the
 *   snapshot is a baseline, so frames before it are no longer needed.
 */
import { THREAD_CURSOR_RE } from "@wolfpack/protocol";

export interface RingInput {
  cursor: string;
  kind: "event" | "snapshot" | "error";
  /** The SSE block exactly as the machine sent it (no trailing blank line). */
  raw: string;
}
export interface RingFrame extends RingInput {
  boot: string;
  seq: number;
}
export type RingSince = { kind: "replay"; frames: RingFrame[] } | { kind: "resync" };

export function parseCursor(cursor: string | undefined): { boot: string; seq: number } | undefined {
  if (cursor === undefined || !THREAD_CURSOR_RE.test(cursor)) return undefined;
  const at = cursor.lastIndexOf(":");
  return { boot: cursor.slice(0, at), seq: Number(cursor.slice(at + 1)) };
}

export function createThreadRing(size: number) {
  const cap = Math.max(1, Math.floor(size));
  let frames: RingFrame[] = [];
  /** Cursor of the frame most recently evicted from the front: a client holding it is still exactly continuable. */
  let base: string | undefined;
  let boot: string | undefined;

  const clear = () => {
    frames = [];
    base = undefined;
  };

  return {
    push(f: RingInput): void {
      const c = parseCursor(f.cursor);
      if (!c) return;
      if (c.boot !== boot) {
        clear();
        boot = c.boot;
      }
      const tail = frames[frames.length - 1];
      if (f.kind === "snapshot" || (tail && c.seq <= tail.seq)) clear();
      frames.push({ ...f, boot: c.boot, seq: c.seq });
      if (frames.length > cap) base = frames.shift()!.cursor;
    },
    since(cursor: string | undefined): RingSince {
      const c = parseCursor(cursor);
      if (!c || c.boot !== boot || !frames.length) return { kind: "resync" };
      if (cursor === base) return { kind: "replay", frames: frames.slice() };
      const at = frames.findIndex((f) => f.cursor === cursor);
      return at < 0 ? { kind: "resync" } : { kind: "replay", frames: frames.slice(at + 1) };
    },
    startsWithSnapshot: () => frames[0]?.kind === "snapshot",
    all: (): RingFrame[] => frames.slice(),
    size: () => frames.length,
    clear,
  };
}
