import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent } from "@wolfpack/protocol";
import { runawayNotice } from "../../src/shared/shell/runaway-notice.ts";

const ev = (o: Partial<ActivityEvent>): ActivityEvent =>
	({ v: 1, id: "e1", pack: "p", ts: 1_000_000, ttlMs: 1000, actor: { kind: "thread", wolf: "ranger", threadId: "t 1" }, verb: "runaway-killed", detail: { count: 30, summary: "Killed 30 runaway processes · t1 · node -e x · ran 80 min (orphan, killed)" }, ...o }) as ActivityEvent;

describe("runawayNotice", () => {
	it("a fresh runaway-killed event gives one notice with the summary and the thread route", () => {
		assert.deepEqual(runawayNotice(ev({}), 1_030_000), {
			key: "runaway:e1",
			title: "ranger · runaway processes killed",
			body: "Killed 30 runaway processes · t1 · node -e x · ran 80 min (orphan, killed)",
			route: "/threads?id=t%201",
		});
	});
	it("a replayed old event or another verb gives none", () => {
		assert.equal(runawayNotice(ev({}), 1_000_000 + 121_000), null);
		assert.equal(runawayNotice(ev({ verb: "bound" }), 1_000_000), null);
	});
});
