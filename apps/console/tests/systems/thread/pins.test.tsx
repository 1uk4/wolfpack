/** Seam: systems/thread pins (TH-21.1–21.2, 21.7): which objects the pinned strip lists, and how the strip draws each kind. */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { derivePins } = await import("../../../src/systems/thread/model/pins.ts");


const obj = (objectId: string, objectType: string, data: unknown, extra: Record<string, unknown> = {}) => ({ type: "object", id: objectId, objectId, objectType, rev: 1, data, ...extra });
const msg = (id: string, ...parts: unknown[]) => ({ id, role: "assistant" as const, parts: parts as never[] });

const checklist = (title: string) => ({ title, items: [{ id: "a", label: "Wire it", state: "done" }, { id: "b", label: "Test it", state: "todo" }] });
const decision = { title: "Which lamp", options: [{ id: "x", label: "LED" }, { id: "y", label: "Halogen" }], chosen: "x", rationale: "Cooler." };
const graph = { nodes: [{ id: "n1", label: "Plan", kind: "step", status: "done" }, { id: "n2", label: "Build", kind: "step", status: "todo" }], edges: [{ from: "n2", to: "n1" }] };
const view = { kind: "work", id: "work-wolfpack-abc1234", title: "The lamp task" };

describe("derivePins", () => {
	it("keeps only the newest checklist, decision and graph but every view", () => {
		const pins = derivePins([
			msg("m1", obj("c1", "checklist", checklist("Old"), { recency: 1 }), obj("v1", "view", view, { recency: 2 }), obj("v2", "view", { ...view, id: "work-wolfpack-def5678" }, { recency: 3 })),
			msg("m2", obj("c2", "checklist", checklist("New"), { recency: 4 }), obj("d1", "decision", decision, { recency: 5 }), obj("g1", "graph", graph, { recency: 6 })),
		]);
		assert.deepEqual(pins.map((p: { objectId: string }) => p.objectId).sort(), ["c2", "d1", "g1", "v1", "v2"]);
	});

	it("leaves out an object the agent unpinned, and an object the owner dismissed until a higher pinRev", () => {
		const parts = [msg("m1", obj("c1", "checklist", checklist("A"), { pinned: false, pinRev: 2 }), obj("d1", "decision", decision, { pinRev: 1 }))];
		assert.deepEqual(derivePins(parts).map((p: { objectId: string }) => p.objectId), ["d1"]);
		assert.deepEqual(derivePins(parts, new Map([["d1", 1]])).map((p: { objectId: string }) => p.objectId), []);
		const repinned = [msg("m1", obj("d1", "decision", decision, { pinRev: 2 }))];
		assert.deepEqual(derivePins(repinned, new Map([["d1", 1]])).map((p: { objectId: string }) => p.objectId), ["d1"]);
	});

	it("takes the highest rev of an object shown twice", () => {
		const pins = derivePins([msg("m1", obj("c1", "checklist", checklist("First"))), msg("m2", obj("c1", "checklist", checklist("Second"), { rev: 2 }))]);
		assert.equal(pins.length, 1);
		assert.equal((pins[0] as { data: { title: string } }).data.title, "Second");
	});

	it("skips an object whose data does not fit its type", () => {
		assert.deepEqual(derivePins([msg("m1", obj("c1", "checklist", { items: "nope" }))]), []);
	});
});
