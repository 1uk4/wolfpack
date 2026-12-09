import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeGroupShapes } from "../../../src/systems/graph/model/group-regions.ts";

describe("bubble radius", () => {
	const ring = (cx: number, n: number): Record<string, { x: number; y: number }> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${cx}-${i}`, { x: cx + (i % 2 ? 10 : -10), y: i }]));
	const ids = (cx: number, n: number) => Object.keys(ring(cx, n));

	it("does not let one far outlier inflate a bubble", () => {
		const points: Record<string, { x: number; y: number }> = { ...ring(0, 20), far: { x: 1000, y: 0 } };
		const [s] = computeGroupShapes([{ id: "grp-1", label: "acme", color: "#112233", parts: [[...ids(0, 20), "far"]] }], (id) => points[id], null);
		assert.ok(s!.parts[0]!.r < 250, `r=${s!.parts[0]!.r}`);
	});
});
