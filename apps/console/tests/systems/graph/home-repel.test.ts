/** createGraphSimulation homeRepel: a soft live repeller; gravity-pulled nodes are held off home, far nodes and pinned nodes are untouched. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGraphSimulation, type LayoutNode } from "../../../src/systems/graph/model/layout.ts";

describe("homeRepel", () => {
	it("keeps gravity-pulled nodes off the home icon while the sim runs, and leaves pinned nodes alone", () => {
		const nodes: LayoutNode[] = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, x: (i % 5) * 3, y: Math.floor(i / 5) * 3 }));
		nodes.push({ id: "pinned", x: 1, y: 1, fx: 1, fy: 1 });
		const edges = nodes.slice(1, 30).map((n) => ({ from: "n0", to: n.id }));
		const sim = createGraphSimulation(nodes, edges, { gravity: { x: 0, y: 0, strength: 0.5 }, homeRepel: { x: 0, y: 0, radius: 70 } });
		for (let i = 0; i < 100; i++) sim.tick();
		const onTop = nodes.filter((n) => n.id !== "pinned" && Math.hypot(n.x ?? 0, n.y ?? 0) <= 17).map((n) => n.id);
		assert.deepEqual(onTop, []);
		assert.equal(nodes.find((n) => n.id === "pinned")!.x, 1);
	});
});
