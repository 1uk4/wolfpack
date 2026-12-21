import assert from "node:assert/strict";
import { test } from "node:test";
import { activePulses, batchPulses, firingAt, realTimeAt, scheduleFires, snapFire, timelineOf, REPLAY_TOTAL_MS } from "../../../src/systems/graph/model/kb-replay-fire.ts";
import { kbNerveState } from "../../../src/systems/graph/model/live/kb-life.ts";
import { drawKbNerves, type KbDrawHost } from "../../../src/systems/graph/views/canvas/kb-life-draw.ts";
import type { Batch, Change } from "../../../src/systems/graph/model/kb-replay.ts";

// run 1800 + glow 10000 + ring 2600
const LIFE = 14_400;

const change = (i: number, extra: Partial<Change> = {}): Change => ({ at: "2026-11-05T09:00:00.000Z", entryId: `kb-wolfpack-e${i}`, action: "create", title: `E${i}`, domain: "wolfpack", path: [{ id: "wolfpack", title: "wolfpack" }, { id: "hub", title: "Hub" }], ...extra });
const batch = (n: number, id = "b", at = 0): Batch => ({ id, at, kind: "sweep", counts: { create: n }, domains: ["wolfpack"], changes: Array.from({ length: n }, (_, i) => change(i)) });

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

const NOW = Date.parse("2026-12-20T12:00:00Z");
const H = 3_600_000;
// four batches within 5 s of replay time of each other: they queue one nerve life apart and the clock grows past 48 s
const queued = (): ReturnType<typeof timelineOf> => timelineOf([batch(1, "a", NOW - 24 * H + 10), batch(1, "b", NOW - 24 * H + 20), batch(1, "c", NOW - 24 * H + 30), batch(1, "d", NOW - 24 * H + 40)], NOW);

test("the clock grows past 48 s when batches queue, and ticks, end and label share it", () => {
	const empty = timelineOf([], NOW);
	assert.equal(empty.end, REPLAY_TOTAL_MS);
	const tl = queued();
	assert.equal(tl.list[3]!.fire > 0, true);
	assert.equal(tl.end, tl.list[3]!.fire + LIFE);
	assert.equal(tl.end > REPLAY_TOTAL_MS, true); // four queued lives (57.6 s) outgrow the 48 s window
	const late = timelineOf(Array.from({ length: 5 }, (_, i) => batch(1, `x${i}`, NOW - 1000 + i)), NOW);
	assert.equal(late.end, late.list[4]!.fire + LIFE);
	assert.equal(late.end > REPLAY_TOTAL_MS, true);
	// the label is the real time of the batch that fired last, never past now
	assert.equal(realTimeAt(late, late.list[4]!.fire, NOW), NOW - 1000 + 4);
	assert.equal(realTimeAt(late, late.end, NOW) <= NOW, true);
	assert.equal(realTimeAt(late, 0, NOW) <= NOW - 24 * H + 1, true);
});

test("a scrub near a batch's fire time snaps to it and that batch is the one firing from there", () => {
	const tl = queued();
	const [a, b] = [tl.list[0]!, tl.list[1]!];
	assert.equal(snapFire(tl, b.fire + 399), b.fire);
	assert.equal(snapFire(tl, b.fire + 401), undefined);
	assert.equal(firingAt(tl, a.fire), "a");
	assert.equal(firingAt(tl, b.fire + 1), "b");
	assert.equal(firingAt(tl, null), null);
	assert.equal(firingAt(tl, tl.end), null);
});

test("drawKbNerves draws a fired pulse and nothing for one not yet fired at the clock", () => {
	let calls = 0;
	const ctx: unknown = new Proxy({}, { get: (_t, k) => (k === "canvas" ? {} : (..._a: unknown[]) => { calls++; return ctx; }), set: () => true });
	const host: KbDrawHost = { nodePos: (id) => ({ x: id.length * 10, y: id.length * 7 }), hasNode: () => true, edgesOf: () => [{ from: "dom:wolfpack", to: "sec:hub" }, { from: "sec:hub", to: "ent:kb-wolfpack-e0" }], nodeColor: () => "#fff", center: () => ({ x: 0, y: 0 }), colors: { node: "#fff", label: "#fff", hoverText: "#fff" }, fontFamily: "sans" };
	const p = batchPulses(batch(1), 5000).pulses;
	drawKbNerves(ctx as CanvasRenderingContext2D, p, host, 1, 4999, false);
	assert.equal(calls, 0);
	drawKbNerves(ctx as CanvasRenderingContext2D, p, host, 1, 5000 + 1000, false);
	assert.equal(calls > 0, true);
});
