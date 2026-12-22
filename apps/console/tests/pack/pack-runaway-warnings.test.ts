import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityHistoryRowWire } from "@wolfpack/protocol";
import { healthTone } from "../../src/systems/pack/model/index.ts";
import { killText, killWarnings } from "../../src/systems/pack/model/runaway-warnings.ts";

const NOW = 100 * 3600_000;
const rec = (id: string, ageH: number, data: Record<string, unknown> = {}): ActivityHistoryRowWire => ({ source: "activity", id, ts: NOW - ageH * 3600_000, verb: "runaway-killed", actor: { kind: "thread", wolf: "howler", threadId: "t1", title: "Fix build" }, data: { command: "sleep 900", runtimeS: 900, killReason: "orphan", count: 1, ...data } } as ActivityHistoryRowWire);

describe("watchdog kill warnings", () => {
	it("keeps the last 24 h, newest first, at most 5, without dismissed ones", () => {
		const rows = [rec("old", 25), rec("a", 5), rec("b", 1), rec("c", 2), rec("d", 3), rec("e", 4), rec("f", 6), rec("g", 0.5)];
		assert.deepEqual(killWarnings(rows, NOW, new Set()).map((w) => w.id), ["g", "b", "c", "d", "e"]);
		assert.deepEqual(killWarnings(rows, NOW, new Set(["g", "b"])).map((w) => w.id), ["c", "d", "e", "a", "f"]);
	});
	it("names wolf, thread, command, runtime and action, with a count for a batch", () => {
		const [w] = killWarnings([rec("a", 1, { count: 3, killReason: "cpu" })], NOW, new Set());
		assert.equal(killText(w!), "howler · Fix build · `sleep 900` · ran 15 min · killed (cpu) · 3 processes");
	});
	it("turns an ok pack warn only while a warning stands", () => {
		assert.equal(healthTone("ok", 1), "warn");
		assert.equal(healthTone("ok", 0), "ok");
		assert.equal(healthTone("down", 1), "bad");
	});
});
