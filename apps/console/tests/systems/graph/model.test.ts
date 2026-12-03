import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { featureProgress, progressShare } from "../../../src/systems/graph/model/progress.ts";
import { balancePoint, featureSaveId, keepApart, keepClear, floatStep, newFloatBody, releaseDrag, wolfGoals, wolfSaveId } from "../../../src/systems/graph/model/float.ts";
import { applyActivity } from "../../../src/systems/graph/model/live.ts";
import { directTrip } from "../../../src/systems/graph/model/trips.ts";
import { sanitizeGraphSettings } from "../../../src/systems/graph/model/settings.ts";
import { sanitizePositions } from "../../../src/systems/graph/model/positions.ts";
import type { PackGraph } from "@wolfpack/protocol";

describe("feature progress ring", () => {
	it("counts completed children, skips archived ones, and gives no ring without counted children", () => {
		const rows = [
			{ id: "F", stage: "build" },
			{ id: "a", stage: "shipped", partOf: "F" },
			{ id: "b", stage: "live", partOf: "F" },
			{ id: "c", stage: "build", partOf: "F" },
			{ id: "d", stage: "graduated", partOf: "F", archived: true },
			{ id: "G", stage: "build" },
			{ id: "e", stage: "shipped", partOf: "G", archived: true },
		];
		const p = featureProgress(rows);
		assert.deepEqual(p.get("F"), { done: 2, total: 3 });
		assert.equal(p.has("G"), false);
		assert.equal(progressShare(p.get("F")), 2 / 3);
		assert.equal(progressShare(undefined), undefined);
		assert.equal(progressShare({ done: 0, total: 0 }), undefined);
	});
});

describe("floating home wolves", () => {
	it("settle at the weighted middle of their pulls, and at the fallback with no pull", () => {
		assert.deepEqual(balancePoint([{ x: 0, y: 0, w: 1 }, { x: 10, y: 20, w: 3 }], { x: 99, y: 99 }), { x: 7.5, y: 15 });
		assert.deepEqual(balancePoint([{ x: 5, y: 5, w: 0 }], { x: 1, y: 2 }), { x: 1, y: 2 });
	});

	it("glide on a damped spring toward the goal, stay put while dragged, and resume from the drop point", () => {
		const b = newFloatBody(0, 0);
		floatStep(b, { x: 100, y: 0 }, 0.1, 1.4, false);
		assert.ok(b.x > 0 && b.x < 100);
		b.pinned = true;
		const held = b.x;
		floatStep(b, { x: 100, y: 0 }, 0.1, 1.4, false);
		assert.equal(b.x, held);
		b.x = 40;
		releaseDrag(b);
		assert.deepEqual([b.pinned, b.vx, b.x], [false, 0, 40]);
		floatStep(b, { x: 100, y: 0 }, 0.016, 1.4, true);
		assert.deepEqual([b.x, b.y], [100, 0]);
	});

	it("are kept clear of the den and apart from each other", () => {
		assert.deepEqual(keepClear({ x: 3, y: 4 }, { x: 0, y: 0 }, 10), { x: 6, y: 8 });
		assert.deepEqual(keepClear({ x: 30, y: 0 }, { x: 0, y: 0 }, 10), { x: 30, y: 0 });
		const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
		keepApart(pts, 20);
		assert.deepEqual(pts, [{ x: -5, y: 0 }, { x: 15, y: 0 }]);
	});

	it("save their positions under stable ids", () => {
		assert.deepEqual([wolfSaveId("scout"), featureSaveId("work-wolfpack-abc1234")], ["home:scout", "feature:work-wolfpack-abc1234"]);
		const saved = sanitizePositions({ "home:scout": { x: 1, y: 2 }, "feature:w": { x: 3, y: 4 }, "work:x": { x: 5, y: 6 }, "bad": { x: 7, y: 8 }, "home:nan": { x: Number.NaN, y: 0 }, "__proto__": { x: 1, y: 1 } });
		assert.deepEqual(saved, { "home:scout": { x: 1, y: 2 }, "feature:w": { x: 3, y: 4 }, "work:x": { x: 5, y: 6 } });
	});
});

describe("feature wolves pinned on their work node", () => {
	const graph: PackGraph = {
		v: 1, pack: "p", at: 0,
		nodes: [
			{ id: "wolf:scout", kind: "wolf", label: "scout" },
			{ id: "thr:t1", kind: "thread", label: "t1" },
			{ id: "thr:t2", kind: "thread", label: "t2" },
			{ id: "work:W", kind: "work-item", label: "W" },
			{ id: "ent:e", kind: "kb-entry", label: "e" },
		],
		edges: [
			{ from: "wolf:scout", to: "thr:t1", kind: "runs" },
			{ from: "wolf:scout", to: "thr:t2", kind: "runs" },
			{ from: "thr:t1", to: "work:W", kind: "bound-to" },
			{ from: "wolf:scout", to: "ent:e", kind: "reads" },
		],
	};
	const at = new Map([["work:W", { x: 100, y: 0 }], ["ent:e", { x: 0, y: 100 }], ["hub", { x: 0, y: 0 }]]);

	it("a thread bound to a work item sits on that node; the home wolf floats to the middle of its pulls", () => {
		const g = wolfGoals(graph, at, { x: 0, y: 0 }, { den: 1, feature: 0.5, target: 0.5 });
		assert.deepEqual(g.pinned.get("thr:t1"), { x: 100, y: 0 });
		assert.equal(g.pinned.has("thr:t2"), false);
		// den (0,0) w1, bound feature wolf on (100,0) w0.5, read entry (0,100) w0.5 -> (50/2, 50/2)
		assert.deepEqual(g.home.get("wolf:scout"), { x: 25, y: 25 });
	});
});

describe("straight trips", () => {
	it("a trip is one leg to the spot beside the target, with no domain stop in between", () => {
		const trip = directTrip({ x: 0, y: 0 }, { x: 100, y: 0 }, 6, 10, 4, 1);
		assert.deepEqual(trip, [{ x: 20, y: 0 }]);
	});
});

describe("live errands", () => {
	const ev = { v: 1 as const, id: "e1", pack: "p", ts: 1000, ttlMs: 500, actor: { kind: "wolf" as const, wolf: "scout" }, verb: "kb-read" as const, target: { kind: "kb-entry" as const, id: "x" } };
	it("send a wolf to a drawn target for the event's ttl and drop it afterwards; undrawn targets are ignored", () => {
		const ids = new Set(["ent:x"]);
		const a = applyActivity(new Map(), ev, ids, 1000);
		assert.deepEqual(a.get("wolf:scout"), { target: "ent:x", until: 1500 });
		assert.equal(applyActivity(a, { ...ev, id: "e2", target: { kind: "kb-entry", id: "zzz" } }, ids, 1600).size, 0);
	});
});

describe("render settings", () => {
	it("draw dependency arrows by default, also for settings saved before the toggle, and obey an explicit off", () => {
		assert.equal(sanitizeGraphSettings(undefined).depArrows, true);
		assert.equal(sanitizeGraphSettings({ legacy: 1 }).depArrows, true);
		assert.equal(sanitizeGraphSettings({ depArrows: false }).depArrows, false);
	});
});
