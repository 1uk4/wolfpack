/** Seam: graph/model/kb-replay: batching of KB changes, opacity by age, path to graph node ids. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupBatches, nodeIdsOf, opacityByAge, setsAt } from "../../../src/systems/graph/model/kb-replay.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const ch = (at: string, entryId: string, extra: object = {}) => ({ at, entryId, action: "create" as const, ...extra });

describe("kb-replay", () => {
	it("groups by runId, gives a change without runId its own batch, drops changes older than 24h, newest first", () => {
		const b = groupBatches([
			ch("2026-12-20T10:00:00Z", "a", { runId: "r1", domain: "wolfpack" }),
			ch("2026-12-20T10:05:00Z", "b", { runId: "r1", action: "merge", domain: "snapjack" }),
			ch("2026-12-20T11:00:00Z", "c"),
			ch("2026-12-19T11:00:00Z", "old", { runId: "r0" }),
		], NOW);
		assert.deepEqual(b.map((x) => x.changes.map((c) => c.entryId)), [["c"], ["b", "a"]]);
		assert.deepEqual(b[1]!.counts, { merge: 1, create: 1 });
		assert.deepEqual(b[1]!.domains, ["snapjack", "wolfpack"]);
	});
	it("fades from 1 to 0.35 (above the canvas dim 0.2) over 24h in 0.05 steps", () => {
		assert.equal(opacityByAge(0), 1);
		assert.ok(Math.abs(opacityByAge(6 * 3_600_000) - 0.85) < 1e-9);
		assert.ok(Math.abs(opacityByAge(24 * 3_600_000) - 0.35) < 1e-9);
	});
	it("maps a path to dom:, sec: and ent: node ids", () => {
		assert.deepEqual(nodeIdsOf({ entryId: "e1", domain: "wolfpack", path: [{ id: "wolfpack", title: "wolfpack" }, { id: "s1", title: "A" }, { id: "s2", title: "B" }] }), ["dom:wolfpack", "sec:s1", "sec:s2", "ent:e1"]);
	});
	it("lights only batches at or before the playhead", () => {
		const b = groupBatches([ch("2026-12-20T10:00:00Z", "a", { runId: "r1" }), ch("2026-12-20T11:00:00Z", "b", { runId: "r2" })], NOW);
		const s = setsAt(b, Date.parse("2026-12-20T10:30:00Z"));
		assert.equal(s.length, 1);
		assert.deepEqual([...s[0]!.ids], ["ent:a"]);
	});
});
