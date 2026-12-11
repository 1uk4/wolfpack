/** The sim's home repeller follows the Den: after the Den moves, a node at the new spot is pushed out and the node at the old spot is no longer held off. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { advanceSim, buildSim, createSimState, moveHome, reheat } from "../../../src/systems/graph/views/canvas/sim-driver.ts";

function run(moveDen: boolean): { old: number; far: number } {
	const nodes = [{ id: "old", label: "o", x: 5, y: 0 }, { id: "far", label: "f", x: 300, y: 0 }];
	const s = createSimState({ onCommit: () => {} });
	buildSim(s, { nodes: nodes as never, edges: [], home: { x: 0, y: 0, radius: 100 } });
	reheat(s, 1);
	for (let i = 0; i < 300; i++) advanceSim(s);
	if (moveDen) moveHome(s, { x: nodes[1]!.x! - 20, y: 0, radius: 100 }); // the Den dropped just beside the second node
	for (let i = 0; i < 300; i++) advanceSim(s);
	return { old: nodes[0]!.x!, far: nodes[1]!.x! };
}

it("a moved den pushes the node at the new spot away and stops holding off the node at the old spot", () => {
	const stayed = run(false);
	const moved = run(true);
	assert.ok(stayed.old > 20, "with the den at the old spot the node there is held off it");
	assert.ok(moved.old < stayed.old - 10, "the old spot repels nothing any more: the node falls back");
	assert.ok(moved.far > stayed.far + 10, "the node at the new spot is pushed out");
});
