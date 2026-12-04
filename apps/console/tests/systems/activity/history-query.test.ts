/** The Activity page's URL contract: filters as query params, and a graph node id as ?target=. Ported from the old console's test, with hash-route links. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activityHrefForGraphId, dayEndMs, graphNodeIdForTarget, historyQueryFromParams } from "../../../src/systems/activity/model/history-query.ts";

describe("activity history query", () => {
	it("maps a graph node id to targetKind and targetId, keeping the other filters", () => {
		const q = historyQueryFromParams(new URLSearchParams("target=work:Ab12&verb=shipped&actor=ranger&workspace=alpha&since=100&until=200&cursor=c1"));
		assert.deepEqual(q, { targetKind: "work-item", targetId: "Ab12", verb: "shipped", actor: "ranger", workspace: "alpha", since: "100", until: "200", cursor: "c1" });
	});
	it("drops unknown params, blank values and a target that maps to nothing", () => {
		assert.deepEqual(historyQueryFromParams(new URLSearchParams("target=mach:mac-1")), { targetKind: "machine", targetId: "mac-1" });
		assert.deepEqual(historyQueryFromParams(new URLSearchParams("target=ws:alpha")), { targetKind: "workspace", targetId: "alpha" });
		assert.deepEqual(historyQueryFromParams(new URLSearchParams("target=den:t1&verb=&bogus=1&targetKind=x")), {});
	});
	it("accepts a bare full work id and kind:id as the target filter", () => {
		assert.deepEqual(historyQueryFromParams(new URLSearchParams("target=work-demo-Abc1234")), { targetKind: "work-item", targetId: "work-demo-Abc1234" });
		assert.deepEqual(historyQueryFromParams(new URLSearchParams("target=thread:t9")), { targetKind: "thread", targetId: "t9" });
		assert.deepEqual(historyQueryFromParams(new URLSearchParams("target=work-item:work-demo-Abc1234")), { targetKind: "work-item", targetId: "work-demo-Abc1234" });
		assert.deepEqual(historyQueryFromParams(new URLSearchParams("target=nonsense:x")), {});
	});
	it("builds the History hash link for a node id, and null where no target maps", () => {
		assert.equal(activityHrefForGraphId("ent:abc"), "#/activity?target=ent%3Aabc");
		assert.equal(activityHrefForGraphId("den:t1"), null);
	});
	it("names the graph node of a row target, and null where the map has none", () => {
		assert.equal(graphNodeIdForTarget({ kind: "work-item", id: "Ab12" }), "work:Ab12");
		assert.equal(graphNodeIdForTarget({ kind: "kb-section", id: "s1" }), null);
	});
	it("an `until` day runs through the end of that UTC day", () => {
		assert.equal(dayEndMs("2026-11-03"), Date.UTC(2026, 10, 3, 23, 59, 59, 999));
		assert.equal(dayEndMs("not a date"), null);
	});
});
