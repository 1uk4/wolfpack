import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeGroupShapes, workspaceRims } from "../../../src/systems/graph/model/group-regions.ts";

const pos = (id: string) => ({ acme1: { x: 0, y: 0 }, acme2: { x: 100, y: 0 }, mine1: { x: 500, y: 0 } })[id as "acme1"];

describe("workspace bubble rims", () => {
	const shapes = computeGroupShapes(
		[
			{ id: "ws:acme", label: "acme", color: "#112233", parts: [["acme1", "acme2"]] },
			{ id: "grp-1", label: "alpha", color: "#445566", parts: [["mine1"]] },
		],
		pos,
		null,
	);

	it("gives a ws: group a rim at its radius with a constant on-screen width and its label at the top", () => {
		const rims = workspaceRims(shapes, 0.5);
		assert.equal(rims.length, 1);
		const r = rims[0]!;
		assert.equal(r.label, "acme");
		assert.equal(r.color, "#112233");
		assert.equal(r.r, 140); // half the 100 spread (50) + 90 pad
		assert.equal(r.lineWidth, 3 / 0.5);
		assert.deepEqual({ x: r.x, y: r.y }, { x: 50, y: 0 });
		assert.equal(r.labelY, -140);
	});

	it("leaves user-defined groups without a rim", () => {
		assert.ok(!workspaceRims(shapes, 1).some((r) => r.label === "alpha"));
	});
});
