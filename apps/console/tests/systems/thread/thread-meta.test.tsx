/** Seam: ThreadStatus, the pane header's status slot: the git row and the cost come from GET /v1/threads/:id/git and /cost (F17f A3b, work-wolfpack-nN6Dwwj), fresh on thread events and at turn end. Fake SDK, real data layer, in a DOM. */
import { act, useState } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";
import { mountView, fakeHub, tick, text, unmountView } from "../../helpers/mount-view.tsx";

const { ThreadStatus } = await import("../../../src/systems/thread/views/ThreadStatus.tsx");

afterEach(() => { mock.timers.reset(); unmountView(); });

const GIT = { branch: "feat/alpha-lamp", base: "wolf/wolf2", ahead: 2, behind: 1, dirty: true, changed: 3, head: { sha: "abc1234", subject: "Fix the lamp" } };
const COST = { input: 1200, output: 340, cacheRead: 9000, cacheWrite: 50, calls: 7, usd: 0.4321, partial: false };

function fakeApi(o: { git?: unknown; cost?: unknown } = {}) {
	const calls = { git: 0, cost: 0 };
	const answer = async (v: unknown) => { if (v instanceof Error) throw v; return v; };
	const api = {
		threads: {
			git: async () => { calls.git++; return answer("git" in o ? o.git : GIT); },
			cost: async () => { calls.cost++; return answer("cost" in o ? o.cost : COST); },
		},
	};
	return { api, calls };
}
const notFound = () => new V1ClientError("not_found", "no such thread");
const status = (working = false) => <ThreadStatus threadId="alpha/t1" wolf="alpha" working={working} hex="#fff" state={"live" as never} />;

let setWorking: (w: boolean) => void = () => {};
function Harness({ start }: { start: boolean }) {
	const [w, set] = useState(start);
	setWorking = set;
	return status(w);
}

describe("ThreadStatus git row and cost", () => {
	it("shows the branch with ahead, behind and changed, and the cost in dollars with counts", async () => {
		const { api } = fakeApi();
		const m = await mountView(status(), { hash: "#/", api });
		assert.match(text(m.host), /feat\/alpha-lamp ↑2 ↓1 • 3 changed/);
		assert.match(text(m.host), /\$0\.43/);
		assert.match(text(m.host), /7 calls/);
	});

	it("says no cost data when usd is null, and marks a partial total with its since date", async () => {
		const { api } = fakeApi({ cost: { ...COST, usd: null, partial: true, since: "2026-11-20T08:00:00.000Z" } });
		const m = await mountView(status(), { hash: "#/", api });
		assert.match(text(m.host), /no cost data/);
		assert.match(text(m.host), /since 2026-11-20/);
	});

	it("draws neither when the thread has no worktree or the server does not know it", async () => {
		const { api } = fakeApi({ git: { worktree: null }, cost: notFound() });
		const m = await mountView(status(), { hash: "#/", api });
		assert.equal(m.host.querySelector("[data-testid=thread-git]"), null);
		assert.equal(m.host.querySelector("[data-testid=thread-cost]"), null);
	});

	it("reads git again on this thread's event only", async () => {
		const { api, calls } = fakeApi();
		const hub = fakeHub();
		await mountView(status(), { hash: "#/", api, hub });
		assert.equal(calls.git, 1);
		await act(async () => { hub.emit("thread.events", "thread.closed", { threadId: "alpha/other" }); await tick(); });
		assert.equal(calls.git, 1);
		await act(async () => { hub.emit("thread.events", "thread.card-raised", { threadId: "alpha/t1" }); await tick(); });
		assert.equal(calls.git, 2);
	});

	it("reads git and cost when the turn ends, and the cost once more 6 s later", async () => {
		const { api, calls } = fakeApi();
		await mountView(<Harness start />, { hash: "#/", api });
		assert.deepEqual(calls, { git: 1, cost: 1 });
		mock.timers.enable({ apis: ["setTimeout"] });
		await act(async () => { setWorking(false); });
		mock.timers.tick(6000);
		mock.timers.reset();
		await act(async () => { await tick(); });
		assert.deepEqual(calls, { git: 2, cost: 3 });
	});
});

describe("ThreadStatus working cue and progress ring", () => {
	const withProps = (working: boolean, progress?: { done: number; total: number }) => <ThreadStatus threadId="alpha/t1" wolf="alpha" working={working} hex="#fff" state={"live" as never} {...(progress ? { progress } : {})} />;
	it("shimmers while working and shows the still mark when idle", async () => {
		const { api } = fakeApi();
		const busy = await mountView(withProps(true), { hash: "#/", api });
		assert.ok(busy.host.querySelector("[data-testid=thread-working] [data-working]"));
		assert.ok(busy.host.querySelector("[data-ws-sweep]"));
		unmountView();
		const idle = await mountView(withProps(false), { hash: "#/", api });
		assert.equal(idle.host.querySelector("[data-ws-sweep]"), null);
		assert.match(text(idle.host), /idle/);
	});
	it("wraps the wolf mark in a done/total ring for a bound thread, and none when unbound", async () => {
		const { api } = fakeApi();
		const bound = await mountView(withProps(false, { done: 2, total: 5 }), { hash: "#/", api });
		assert.ok(bound.host.querySelector('[role=group][aria-label="2 of 5 tasks done"]'));
		unmountView();
		const free = await mountView(withProps(false), { hash: "#/", api });
		assert.equal(free.host.querySelector('[aria-label$="tasks done"]'), null);
	});
});
