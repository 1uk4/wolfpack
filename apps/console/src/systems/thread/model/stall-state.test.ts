/** Seam: systems/thread/model/stall-state: the quiet notice shown while a turn runs (quiet stream, tool running, link down). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { stallState } = await import("./stall-state.ts");

const base = { lastEventAt: 100_000, now: 105_000, inflightTool: null, connection: "live" as const, connectionSince: null as number | null, running: true };

describe("stall state", () => {
  it("says nothing while events are fresh", () => {
    assert.deepEqual(stallState(base), { kind: "none", text: "" });
  });
  it("reports a quiet stream after 10 s", () => {
    assert.deepEqual(stallState({ ...base, now: 112_000 }), { kind: "quiet", text: "No updates for 12 s" });
  });
  it("names the in-flight tool instead of calling it a stall", () => {
    const s = stallState({ ...base, now: 112_000 + 168_000, inflightTool: { name: "bash", startedAt: 100_000 } });
    assert.deepEqual(s, { kind: "tool", text: "bash running 3 min" });
  });
  it("reports a dropped link only after the 3 s grace, ahead of a quiet stream", () => {
    const down = { ...base, now: 130_000, connection: "reconnecting" as const };
    assert.deepEqual(stallState({ ...down, connectionSince: 128_000 }), { kind: "none", text: "" });
    assert.deepEqual(stallState({ ...down, connectionSince: 126_000 }), { kind: "link", text: "Connection to the wolf lost. Reconnecting…" });
  });
  it("says nothing once the turn has ended without an error", () => {
    assert.deepEqual(stallState({ ...base, now: 900_000, running: false, connection: "offline", connectionSince: 0 }), { kind: "none", text: "" });
  });
  it("shows Compacting… instead of a quiet or tool hint, and a lost link still wins", () => {
    const c = { ...base, now: 130_000, compacting: true };
    assert.deepEqual(stallState(c), { kind: "compacting", text: "Compacting…" });
    assert.deepEqual(stallState({ ...c, inflightTool: { name: "bash", startedAt: 100_000 } }), { kind: "compacting", text: "Compacting…" });
    assert.deepEqual(stallState({ ...c, running: false }), { kind: "compacting", text: "Compacting…" });
    assert.equal(stallState({ ...c, connection: "offline", connectionSince: 120_000 }).kind, "link");
    assert.equal(stallState({ ...c, compacting: false }).kind, "quiet");
  });
  it("never shows a stale Compacting… while the link is down, even with no turn running", () => {
    const c = { ...base, now: 130_000, compacting: true, running: false, connection: "offline" as const };
    assert.deepEqual(stallState({ ...c, connectionSince: 126_000 }), { kind: "link", text: "Connection to the wolf lost. Reconnecting…" });
    assert.deepEqual(stallState({ ...c, connectionSince: 128_000 }), { kind: "none", text: "" });
  });
});
