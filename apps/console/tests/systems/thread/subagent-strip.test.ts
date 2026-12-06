/** Seam: systems/thread/model/strip-rows: the strip's linger fold, its reserve, and the modal's steer/resume hint. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { visibleStripRows, stripReservePx, messageHint, sendMessage } = await import("../../../src/systems/thread/model/strip-rows.ts");

const T0 = Date.parse("2026-12-03T10:00:00.000Z");
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const kids = [
	{ id: "a", title: "a", state: "running" },
	{ id: "b", title: "b", state: "done", finishedAt: iso(-5) },
	{ id: "c", title: "c", state: "failed", finishedAt: iso(-100) },
	{ id: "d", title: "d", state: "queued" },
] as never[];

describe("strip rows", () => {
	it("a settled child leaves the strip at once by default", () => {
		assert.deepEqual(visibleStripRows(kids, T0).map((c: { id: string }) => c.id), ["a", "d"]);
	});

	it("with a 30s linger a child settled 5s ago stays and one settled 100s ago folds", () => {
		assert.deepEqual(visibleStripRows(kids, T0, 30_000).map((c: { id: string }) => c.id), ["a", "b", "d"]);
	});

	it("reserves 28px a row plus 8, and nothing for an empty strip", () => {
		assert.equal(stripReservePx(kids, T0), 64);
		assert.equal(stripReservePx([], T0), 0);
	});
});

describe("linger fold edge", () => {
	it("a child whose finishedAt is in the future (clock skew) counts as expired", () => {
		const skewed = [{ id: "z", title: "z", state: "done", finishedAt: iso(60) }] as never[];
		assert.deepEqual(visibleStripRows(skewed, T0, 30_000), []);
	});
});

describe("sending a message", () => {
	const conflict = Object.assign(new Error("busy"), { status: 409 });
	it("retries once the other way on a real 409", async () => {
		const modes: string[] = [];
		await sendMessage(async (m: string) => { modes.push(m); if (modes.length === 1) throw conflict; }, "steer");
		assert.deepEqual(modes, ["steer", "reject"]);
	});
	it("does not resend on an error that is not a 409, even if its text says busy or running", async () => {
		const modes: string[] = [];
		await assert.rejects(sendMessage(async (m: string) => { modes.push(m); throw new Error("the agent is busy running"); }, "steer"));
		assert.deepEqual(modes, ["steer"]);
	});
});

describe("message hint", () => {
	it("steers a running or queued child and resumes any other", () => {
		assert.deepEqual(messageHint("running"), { mode: "steer", text: "The subagent is running: your message steers it." });
		assert.equal(messageHint("queued").mode, "steer");
		assert.deepEqual(messageHint("done"), { mode: "resume", text: "The subagent is not running: your message resumes it." });
		assert.equal(messageHint(undefined).mode, "resume");
	});
});
