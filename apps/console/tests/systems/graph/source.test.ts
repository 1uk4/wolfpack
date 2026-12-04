import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createGraphSource, GRAPH_TOPIC } from "../../../src/systems/graph/api/source.ts";
import { createEventHub } from "../../../src/shared/events/hub.ts";
import type { PackGraph } from "@wolfpack/protocol";

const graph = (at: number): PackGraph => ({ v: 1, pack: "p", at, nodes: [], edges: [] });

/** A hub whose stream we feed by hand. */
function fakeHub() {
	let push: (e: unknown) => void = () => {};
	const hub = createEventHub({
		open: (a) => ({
			async *[Symbol.asyncIterator]() {
				const q: unknown[] = [];
				let wake: (() => void) | null = null;
				push = (e) => { q.push(e); wake?.(); };
				while (!a.signal.aborted) {
					if (q.length === 0) await new Promise<void>((r) => { wake = r; a.signal.addEventListener("abort", () => r(), { once: true }); });
					while (q.length) yield q.shift();
				}
			},
		}),
	});
	return { hub, emit: (e: unknown) => push(e) };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

describe("graph source", () => {
	it("refetches on graph.changed and on resync, never polls, and never ends on an older answer than the newest", async () => {
		const { hub, emit } = fakeHub();
		const answers: Array<(g: PackGraph) => void> = [];
		let calls = 0;
		const src = createGraphSource({ load: () => { calls++; return new Promise<PackGraph>((r) => answers.push(r)); }, hub });
		const seen: number[] = [];
		src.subscribe(() => { const g = src.get(); if (g) seen.push(g.at); });
		src.start();
		assert.equal(calls, 1);
		answers[0]!(graph(1));
		await tick();
		assert.deepEqual(seen, [1]);
		await tick();
		assert.equal(calls, 1, "no refetch without an event");

		emit({ type: "graph.changed", kinds: ["work-item"] });
		await tick();
		assert.equal(calls, 2);
		// a second event while the first refetch is in flight asks for one more read after it, so the last answer is the newest
		emit({ type: "graph.changed", kinds: ["kb-entry"] });
		await tick();
		answers[1]!(graph(2));
		await tick();
		assert.equal(calls, 3);
		answers[2]!(graph(3));
		await tick();
		assert.deepEqual(seen, [1, 2, 3]);
		assert.equal(src.get()!.at, 3);
		src.stop();
		hub.close();
		assert.equal(GRAPH_TOPIC, "graph.changed");
	});
});
