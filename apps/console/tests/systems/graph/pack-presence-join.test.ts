import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ActivityEvent, PresenceSnapshot } from "@wolfpack/protocol";
import { emptyLiveState, reduceLive } from "../../../src/systems/graph/model/live/live-state.ts";
import { createLiveActivityApi } from "../../../src/server/pack/live-activity-api.ts";

const snap = (): PresenceSnapshot => {
	const event = { v: 1, id: "e1", pack: "p", ts: 0, ttlMs: 60_000, actor: { kind: "thread", wolf: "howler", threadId: "howler/chat-1" }, verb: "thread-active" } as unknown as ActivityEvent;
	return { v: 1, pack: "p", at: 1000, wolves: [], threads: [{ event, expiresAt: 61_000 }], subagents: [], owner: [] };
};
const reports = [{ wolf: "howler", id: "howler/chat-1", waiting: 2, step: "tool", task: "work-wolfpack-Abc1234" }];

describe("thread reports join the live overlay", () => {
	it("a snapshot with a report puts waiting, step and the bound task on that thread", () => {
		const s = reduceLive(emptyLiveState(), { type: "snapshot", snapshot: snap(), reports, now: 5000 });
		const t = s.threads["howler/chat-1"]!;
		assert.equal(t.waiting, 2);
		assert.equal(t.step, "tool");
		assert.deepEqual(t.bound, { kind: "work-item", id: "work-wolfpack-Abc1234" });
	});

	it("a snapshot with no report, or a report for another thread, leaves the thread as before", () => {
		for (const r of [undefined, [{ wolf: "howler", id: "howler/other", waiting: 1 }]]) {
			const t = reduceLive(emptyLiveState(), { type: "snapshot", snapshot: snap(), ...(r ? { reports: r } : {}), now: 5000 }).threads["howler/chat-1"]!;
			assert.equal(t.waiting, undefined);
			assert.equal(t.step, undefined);
			assert.equal(t.bound, undefined);
		}
	});

	it("GET presence adds the workerd report's thread fields; without the report it answers the snapshot as is", async () => {
		const body = JSON.stringify(snap());
		const hubPresence = { machines: [], consoles: [], hub: {}, wolves: [{ machine: "m", name: "howler", state: "online", threads: [{ id: "howler/chat-1", waiting: 2, step: "tool", task: "work-wolfpack-Abc1234" }, { id: "howler/quiet" }] }] };
		const mk = (reportStatus: number) => (async (u: string) => (u.endsWith("/v1/activity/presence") ? new Response(body, { status: 200 }) : new Response(JSON.stringify(hubPresence), { status: reportStatus }))) as unknown as typeof fetch;
		const req = new Request("http://c/api/activity/presence", { headers: { authorization: "Bearer t" } });
		const env = { WOLFPACK_HUB_URL: "http://hub.test" };
		const joined = (await createLiveActivityApi({ env, fetch: mk(200) }).presence(req).then((r) => r.json())) as { threadReports?: unknown };
		assert.deepEqual(joined.threadReports, reports);
		const plain = await createLiveActivityApi({ env, fetch: mk(500) }).presence(req).then((r) => r.text());
		assert.equal(plain, body);
	});
});
