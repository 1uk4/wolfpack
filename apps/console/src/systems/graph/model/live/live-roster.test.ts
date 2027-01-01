import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyLiveState, reduceLive } from "./live-state.ts";
import { hubWorkNodeId } from "./live-targets.ts";
import { rosterThreadsOf } from "./roster.ts";

describe("feature threads from the console thread roster", () => {
  it("leaves out failed helpers, which the shared thread list carries for the sidebar", () => {
    const rows = rosterThreadsOf({
      alpha: [
        { id: "alpha/home", title: "Home", kind: "home" },
        { id: "alpha/sub-bad", title: "Broke", kind: "subagent", state: "failed" },
      ],
    });
    assert.deepEqual(
      rows.map((r) => r.id),
      ["alpha/home"],
    );
  });

  it("an open feature thread of the roster (the hub graph lists no threads) sits on its feature's work node", () => {
    const rows = rosterThreadsOf({
      alpha: [
        { id: "alpha/feature-work-wolfpack-8LYFQ2L", title: "Graph live motion", kind: "feature", openerThreadId: "alpha/home" },
        { id: "alpha/home", title: "Home", kind: "home" },
        { id: "alpha/chat-1", title: "chat", kind: "chat" },
      ],
    });
    assert.deepEqual(
      rows.map((r) => r.id),
      ["alpha/feature-work-wolfpack-8LYFQ2L", "alpha/home", "alpha/chat-1"],
    );
    const s = reduceLive(emptyLiveState(), { type: "threads", threads: rows, now: 1 });
    const t = s.threads["alpha/feature-work-wolfpack-8LYFQ2L"]!;
    assert.equal(
      hubWorkNodeId(t, (n) => n === "work:8LYFQ2L", "wolfpack"),
      "work:8LYFQ2L",
    );
  });
});
