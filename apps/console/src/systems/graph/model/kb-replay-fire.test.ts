import assert from "node:assert/strict";
import { test } from "node:test";
import { activePulses, batchPulses, scheduleFires } from "./kb-replay-fire";
import { kbNerveState } from "./live/kb-life";
import type { Batch, Change } from "./kb-replay";

// run 1800 + glow 10000 + ring 2600
const LIFE = 14_400;

const change = (i: number, extra: Partial<Change> = {}): Change => ({ at: "2026-11-05T09:00:00.000Z", entryId: `kb-wolfpack-e${i}`, action: "create", title: `E${i}`, domain: "wolfpack", path: [{ id: "wolfpack", title: "wolfpack" }, { id: "hub", title: "Hub" }], ...extra });
const batch = (n: number): Batch => ({ id: "b", at: 0, kind: "sweep", counts: { create: n }, domains: ["wolfpack"], changes: Array.from({ length: n }, (_, i) => change(i)) });

test("a nerve's phase follows the injected clock, not the wall clock", () => {
	const p = { at: 1000 };
	assert.deepEqual(kbNerveState(p, 1900, false), { phase: "run", t: 0.5 });
	assert.equal(kbNerveState(p, 1000 + 1800 + 5000, false).phase, "lit");
	assert.equal(kbNerveState(p, 1000 + LIFE, false).phase, "done");
	assert.equal(kbNerveState(p, Date.now() + 1e9, false).phase, "done");
});

test("batches fire in time order, and one that would overlap the previous waits until its nerve is over", () => {
	// given out of order: sorted by time first; 2nd would fire 5 s after the 1st, so it waits the full 14.4 s; the 3rd is far enough
	assert.deepEqual(scheduleFires([30_000, 0, 5_000]), [30_000, 0, LIFE]);
	assert.deepEqual(scheduleFires([0, 1, 2]), [0, LIFE, 2 * LIFE]);
	assert.deepEqual(scheduleFires([]), []);
});

test("a batch fires every path with the same start time, capped at 60 with the rest counted", () => {
	const { pulses, more } = batchPulses(batch(75), 4000);
	assert.equal(pulses.length, 60);
	assert.equal(more, 15);
	assert.ok(pulses.every((p) => p.at === 4000));
	assert.deepEqual([pulses[0]!.domain, pulses[0]!.sectionPath, pulses[0]!.entryId], ["wolfpack", ["hub"], "kb-wolfpack-e0"]);
});

test("only pulses already fired and not yet finished are active at the replay clock", () => {
	const all = [{ ...batchPulses(batch(1), 1000).pulses[0]! }, { ...batchPulses(batch(1), 50_000).pulses[0]! }];
	assert.equal(activePulses(all, 999).length, 0);
	assert.equal(activePulses(all, 1000).length, 1);
	assert.equal(activePulses(all, 1000 + LIFE).length, 0);
});
