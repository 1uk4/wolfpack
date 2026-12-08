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

describe("bubble radius (work-wolfpack-Bl5y0M6)", () => {
	const ring = (cx: number, n: number): Record<string, { x: number; y: number }> => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${cx}-${i}`, { x: cx + (i % 2 ? 10 : -10), y: i }]));
	const ids = (cx: number, n: number) => Object.keys(ring(cx, n));

	it("does not let one far outlier inflate a bubble", () => {
		const points: Record<string, { x: number; y: number }> = { ...ring(0, 20), far: { x: 1000, y: 0 } };
		const [s] = computeGroupShapes([{ id: "ws:acme", label: "acme", color: "#112233", parts: [[...ids(0, 20), "far"]] }], (id) => points[id], null);
		assert.ok(s!.parts[0]!.r < 250, `r=${s!.parts[0]!.r}`);
	});

	it("always encloses the group's branch nodes, even when they sit far from the rest", () => {
		const points: Record<string, { x: number; y: number }> = { ...ring(0, 20), "br:ws:acme:main": { x: 600, y: 0 }, "br:ws:acme:feat/a": { x: 620, y: 0 } };
		const [s] = computeGroupShapes([{ id: "ws:acme", label: "acme", color: "#112233", parts: [[...ids(0, 20), "br:ws:acme:main", "br:ws:acme:feat/a"]] }], (id) => points[id], null);
		const p = s!.parts[0]!;
		for (const id of ["br:ws:acme:main", "br:ws:acme:feat/a"]) assert.ok(Math.hypot(points[id]!.x - p.x, points[id]!.y - p.y) <= p.r, `${id} outside r=${p.r}`);
	});

	it("shrinks two nearby workspace bubbles until they no longer overlap, leaving user groups alone", () => {
		const points: Record<string, { x: number; y: number }> = { ...ring(0, 6), ...ring(150, 6), ...ring(160, 6) };
		const shapes = computeGroupShapes(
			[
				{ id: "ws:acme", label: "acme", color: "#112233", parts: [ids(0, 6)] },
				{ id: "ws:alpha", label: "alpha", color: "#445566", parts: [ids(150, 6)] },
				{ id: "grp-1", label: "beta", color: "#778899", parts: [ids(160, 6)] },
			],
			(id) => points[id],
			null,
		);
		const [a, b, g] = shapes.map((s) => s.parts[0]!);
		assert.ok(Math.hypot(a!.x - b!.x, a!.y - b!.y) >= a!.r + b!.r - 0.01);
		assert.equal(Math.round(g!.r), 100); // about 10 spread + 90 pad, untouched
	});
});
