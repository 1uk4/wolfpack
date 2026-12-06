import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyLiveState, reduceLive } from "../../../src/systems/graph/model/live/live-state.ts";
import { hubWorkNodeId } from "../../../src/systems/graph/model/live/live-targets.ts";
import { rosterThreadsOf } from "../../../src/systems/graph/model/live/roster.ts";

describe("feature threads from the console thread roster", () => {
	it("an open feature thread of the roster (the hub graph lists no threads) sits on its feature's work node", () => {
		const rows = rosterThreadsOf({
			"1uk4": [
				{ id: "1uk4/feature-work-wolfpack-8LYFQ2L", title: "Graph live motion", kind: "feature", openerThreadId: "1uk4/home" },
				{ id: "1uk4/home", title: "Home", kind: "home" },
				{ id: "1uk4/chat-1", title: "chat", kind: "chat" },
			],
		});
		assert.deepEqual(rows.map((r) => r.id), ["1uk4/feature-work-wolfpack-8LYFQ2L", "1uk4/home", "1uk4/chat-1"]);
		const s = reduceLive(emptyLiveState(), { type: "threads", threads: rows, now: 1 });
		const t = s.threads["1uk4/feature-work-wolfpack-8LYFQ2L"]!;
		assert.equal(hubWorkNodeId(t, (n) => n === "work:8LYFQ2L", "wolfpack"), "work:8LYFQ2L");
	});
});
