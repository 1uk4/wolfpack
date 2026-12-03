import { describe, expect, it } from "vitest";
import { createThreadRing } from "./thread-ring.js";

const ev = (cursor: string) => ({ cursor, kind: "event" as const, raw: `id: ${cursor}\ndata: {"type":"x"}` });
const show = (r: ReturnType<ReturnType<typeof createThreadRing>["since"]>) => (r.kind === "replay" ? r.frames.map((f) => f.cursor) : r.kind);

describe("thread ring", () => {
  it("replays exactly the frames after a cursor inside the ring, once and in order", () => {
    const ring = createThreadRing(10);
    for (const c of ["b1:1", "b1:2", "b1:3", "b1:4"]) ring.push(ev(c));
    expect(show(ring.since("b1:2"))).toEqual(["b1:3", "b1:4"]);
    expect(show(ring.since("b1:4"))).toEqual([]);
  });

  it("clears the ring when a seq does not advance", () => {
    const ring = createThreadRing(10);
    for (const c of ["b1:1", "b1:5", "b1:3"]) ring.push(ev(c));
    expect(ring.size()).toBe(1);
    expect(show(ring.since("b1:5"))).toBe("resync");
  });

  it("answers resync for a cursor older than the ring, ahead of it, malformed, absent, or from another boot", () => {
    const ring = createThreadRing(3);
    for (const c of ["b1:1", "b1:2", "b1:3", "b1:4", "b1:5"]) ring.push(ev(c));
    expect(show(ring.since("b1:1"))).toBe("resync"); // evicted
    expect(show(ring.since("b1:9"))).toBe("resync"); // ahead
    expect(show(ring.since("b2:4"))).toBe("resync"); // other boot
    expect(show(ring.since("junk"))).toBe("resync");
    expect(show(ring.since(undefined))).toBe("resync");
    expect(show(ring.since("b1:2"))).toEqual(["b1:3", "b1:4", "b1:5"]); // the last evicted frame is still an exact anchor
  });

  it("keeps at most the configured number of frames", () => {
    const ring = createThreadRing(200);
    for (let i = 1; i <= 450; i++) ring.push(ev(`b1:${i}`));
    expect(ring.size()).toBe(200);
    expect(show(ring.since("b1:249"))).toBe("resync");
    expect(show(ring.since("b1:250"))).toHaveLength(200);
  });

  it("clears the ring when the machine's boot changes", () => {
    const ring = createThreadRing(10);
    ring.push(ev("b1:1"));
    ring.push(ev("b1:2"));
    ring.push(ev("b2:1"));
    expect(ring.size()).toBe(1);
    expect(show(ring.since("b1:1"))).toBe("resync");
    expect(show(ring.since("b2:1"))).toEqual([]);
  });

  it("restarts the ring at a snapshot, which then serves as the baseline", () => {
    const ring = createThreadRing(10);
    ring.push(ev("b1:1"));
    ring.push({ cursor: "b1:7", kind: "snapshot", raw: "s" });
    ring.push(ev("b1:8"));
    expect(ring.startsWithSnapshot()).toBe(true);
    expect(ring.all().map((f) => f.cursor)).toEqual(["b1:7", "b1:8"]);
    expect(show(ring.since("b1:1"))).toBe("resync");
  });
});
