import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { featureProgress, progressShare } from "../../../src/core/graph/feature-progress.ts";

const w = (id: string, stage: string) => ({ id, kind: "work" as const, stage });

describe("featureProgress", () => {
	it("counts shipped, live and graduated children as done, skips archived ones, and omits parents with no children", () => {
		const nodes = [w("work:f", "in_build"), w("work:a", "shipped"), w("work:b", "live"), w("work:c", "graduated"), w("work:d", "plan"), w("work:e", "archived"), w("work:lonely", "plan"), { id: "ent:x", kind: "entry" as const, stage: undefined }];
		const edges = ["a", "b", "c", "d", "e"].map((c) => ({ source: "work:f", target: `work:${c}`, kind: "hierarchy" }));
		edges.push({ source: "work:f", target: "ent:x", kind: "hierarchy" });
		const p = featureProgress(nodes, edges);
		assert.deepEqual(p.get("work:f"), { done: 3, total: 4 });
		assert.equal(p.has("work:lonely"), false);
		assert.equal(p.has("work:a"), false);
	});

	it("a parent whose only children are archived has no ring", () => {
		const p = featureProgress([w("work:f", "plan"), w("work:e", "archived")], [{ source: "work:f", target: "work:e", kind: "hierarchy" }]);
		assert.equal(p.has("work:f"), false);
	});

	it("the ring share is done over total, and absent without counted children", () => {
		assert.equal(progressShare({ done: 1, total: 4 }), 0.25);
		assert.equal(progressShare({ done: 0, total: 0 }), undefined);
		assert.equal(progressShare(null), undefined);
	});
});
