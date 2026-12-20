/** Seam: graph/model/kb-replay: batching of KB changes, opacity by age, path to graph node ids. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sequentialEnabled, replayDomains, domainOfEntryId, enrichChanges, groupBatches, type Change, nodeIdsOf, opacityByAge, setsAt } from "../../../src/systems/graph/model/kb-replay.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const ch = (at: string, entryId: string, extra: object = {}) => ({ at, entryId, action: "create" as const, ...extra });

describe("kb-replay", () => {
	it("reads every map domain only when the hub reports activityAsync, else wolfpack only", () => {
		const doms = [{ domain: "wolfpack" }, { domain: "alpha" }, { domain: "beta" }];
		assert.deepEqual(replayDomains({ source: { activityAsync: true }, domains: doms }), ["wolfpack", "alpha", "beta"]);
		assert.deepEqual(replayDomains({ source: {}, domains: doms }), ["wolfpack"]);
		assert.deepEqual(replayDomains(undefined), ["wolfpack"]);
	});
	it("groups by runId, gives a change without runId its own batch, drops changes older than 24h, newest first", () => {
		const b = groupBatches([
			ch("2026-12-20T10:00:00Z", "a", { runId: "r1", domain: "wolfpack" }),
			ch("2026-12-20T10:05:00Z", "b", { runId: "r1", action: "merge", domain: "alpha" }),
			ch("2026-12-20T11:00:00Z", "c"),
			ch("2026-12-19T11:00:00Z", "old", { runId: "r0" }),
		], NOW);
		assert.deepEqual(b.map((x) => x.changes.map((c) => c.entryId)), [["c"], ["b", "a"]]);
		assert.deepEqual(b[1]!.counts, { merge: 1, create: 1 });
		assert.deepEqual(b[1]!.domains, ["alpha", "wolfpack"]);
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
	it("groups runId-less changes of one domain under 3 minutes apart as a batch; a runId wins; a gap splits", () => {
		const b = groupBatches([
			ch("2026-12-20T10:00:00Z", "kb-wolfpack-a"),
			ch("2026-12-20T10:02:00Z", "kb-wolfpack-b"),
			ch("2026-12-20T10:10:00Z", "kb-wolfpack-c"),
			ch("2026-12-20T10:01:00Z", "kb-alpha-d"),
			ch("2026-12-20T10:01:30Z", "kb-wolfpack-e", { runId: "r9" }),
		], NOW);
		assert.deepEqual(b.map((x) => [x.kind, x.changes.map((c) => c.entryId).sort()]), [["create", ["kb-wolfpack-c"]], ["batch", ["kb-wolfpack-a", "kb-wolfpack-b"]], ["sweep", ["kb-wolfpack-e"]], ["create", ["kb-alpha-d"]]]);
		assert.deepEqual(b[1]!.domains, ["wolfpack"]);
	});
	it("caps a runId-less chain at 15 minutes from its first change, so a steady stream does not become one batch", () => {
		const stream = Array.from({ length: 12 }, (_, i) => ch(new Date(Date.parse("2026-12-20T10:00:00Z") + i * 2 * 60_000).toISOString(), `kb-wolfpack-${i}`));
		const b = groupBatches(stream, NOW);
		assert.deepEqual(b.map((x) => x.changes.length), [4, 8]);
	});
	it("takes the domain from the entry id and the path from the map's hierarchy edges", () => {
		assert.equal(domainOfEntryId("kb-wolfpack-ab12"), "wolfpack");
		const nodes = [
			{ id: "dom:wolfpack", kind: "domain", label: "Wolfpack", depth: 0 },
			{ id: "sec:s1", kind: "section", label: "Top", depth: 1 },
			{ id: "sec:s2", kind: "section", label: "Sub", depth: 2 },
			{ id: "ent:kb-wolfpack-a", kind: "entry", label: "A", depth: 2, domain: "wolfpack" },
		];
		const edges = [{ source: "dom:wolfpack", target: "sec:s1", kind: "hierarchy" }, { source: "sec:s1", target: "sec:s2", kind: "hierarchy" }, { source: "sec:s2", target: "ent:kb-wolfpack-a", kind: "hierarchy" }];
		const [c, d] = enrichChanges<Change>([ch("2026-12-20T10:00:00Z", "kb-wolfpack-a"), ch("2026-12-20T10:00:00Z", "kb-wolfpack-z", { path: [{ id: "wolfpack", title: "w" }] })], nodes, edges);
		assert.equal(c!.domain, "wolfpack");
		assert.deepEqual(c!.path, [{ id: "wolfpack", title: "Wolfpack" }, { id: "s1", title: "Top" }, { id: "s2", title: "Sub" }]);
		assert.deepEqual(nodeIdsOf(c!), ["dom:wolfpack", "sec:s1", "sec:s2", "ent:kb-wolfpack-a"]);
		assert.deepEqual(d!.path, [{ id: "wolfpack", title: "w" }]);
	});
});

describe("sequentialEnabled", () => {
	const pending = { status: "pending", fetchStatus: "fetching" };
	const idle = { status: "pending", fetchStatus: "idle" };
	const ok = { status: "success", fetchStatus: "idle" };
	const err = { status: "error", fetchStatus: "idle" };
	const busy = { status: "success", fetchStatus: "fetching" };
	it("enables only the next read once the previous settled, so one read is in flight", () => {
		assert.deepEqual(sequentialEnabled([pending, undefined, undefined, undefined]), [true, false, false, false]);
		assert.deepEqual(sequentialEnabled([ok, pending, undefined, undefined]), [true, true, false, false]);
		assert.deepEqual(sequentialEnabled([ok, err, idle, undefined]), [true, true, true, false]);
		assert.deepEqual(sequentialEnabled([ok, busy, undefined]), [true, true, false]);
	});
});
