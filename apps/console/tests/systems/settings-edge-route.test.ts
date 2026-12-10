import assert from "node:assert/strict";
import { test } from "node:test";
import { routeEdge, type RouteRect } from "../../src/systems/settings/model/edge-route.ts";

// Four lanes of 180px with 112px column gaps, rows 60px high with a 24px row gap: the Flow grid.
const rect = (id: string, lane: number, row: number): RouteRect => ({ id, l: lane * 292, r: lane * 292 + 180, t: row * 84, b: row * 84 + 60 });
const all = [
	rect("trig", 0, 0), rect("actor", 1, 0), rect("model", 2, 0), rect("store", 3, 0),
	rect("trig2", 0, 1), rect("actor2", 1, 1), rect("model2", 2, 1), rect("store2", 3, 1),
	rect("trig3", 0, 2), rect("actor3", 1, 2), rect("model3", 2, 2), rect("store3", 3, 2),
];
const get = (id: string) => all.find((r) => r.id === id)!;
const hits = (pts: { x: number; y: number }[], r: RouteRect): boolean => {
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!, b = pts[i]!;
		const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
		if (x1 > r.l + 0.5 && x0 < r.r - 0.5 && y1 > r.t + 0.5 && y0 < r.b - 0.5) return true;
	}
	return false;
};

test("routeEdge: a straight run on one row when nothing is in the way", () => {
	const p = routeEdge(get("model"), get("store"), all)!;
	assert.deepEqual(p.points, [{ x: 764, y: 30 }, { x: 876, y: 30 }]);
});

test("routeEdge: backwards and lane-skipping edges run through the gaps and cross no box", () => {
	for (const [from, to] of [["store2", "model"], ["store3", "actor"], ["model3", "trig"], ["store", "trig3"], ["store2", "actor3"]] as const) {
		const p = routeEdge(get(from), get(to), all)!;
		assert.ok(p, `${from} -> ${to} has a route`);
		for (const r of all) assert.equal(hits(p.points, r), false, `${from} -> ${to} crosses ${r.id}`);
		for (let i = 1; i < p.points.length; i++) assert.ok(p.points[i]!.x === p.points[i - 1]!.x || p.points[i]!.y === p.points[i - 1]!.y, "orthogonal");
	}
});
