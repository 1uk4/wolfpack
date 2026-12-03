/** Seam: src/systems/thread/api (SDK wrapper, source switch, watch runner) against a fake V1 client. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSdkThreadApi, runThreadWatch, selectThreadApi, threadSourceFrom, type ThreadApi } from "../../../src/systems/thread/api/index.ts";

const ev = (id: number, rest: Record<string, unknown>) => ({ id, threadId: "t1", at: "2026-12-03T10:00:00.000Z", actor: { kind: "wolf" }, ...rest });
const detail = { id: "t1", wolf: "howler", kind: "home", title: "T", messages: [], busy: false, lastEventId: 2 };

interface Call { args: Record<string, unknown>; opts: Record<string, unknown> }
/** A fake V1 threads client: each stream call plays the next script (frames with their ids, then end or throw). */
function fakeV1(scripts: { frames: { id: string; event: unknown }[]; then: "end" | "throw" }[]) {
	const calls: Call[] = [];
	let n = 0;
	return {
		calls,
		threads: {
			list: async () => ({ items: [] }),
			get: async () => detail,
			getThreadFocus: async () => ({ workspace: null, itemId: null }),
			async *stream(args: Record<string, unknown>, opts: Record<string, unknown> = {}) {
				calls.push({ args, opts });
				const s = scripts[Math.min(n++, scripts.length - 1)]!;
				for (const f of s.frames) {
					(opts.onEventId as ((id: string) => void) | undefined)?.(f.id);
					yield f.event;
				}
				if (s.then === "throw") throw new Error("dropped");
			},
		},
	};
}

describe("watchThread on the SDK", () => {
	it("opens the stream with a cursor and never a numeric from", async () => {
		const v1 = fakeV1([{ frames: [], then: "end" }]);
		const api = createSdkThreadApi(v1 as never, { reopenDelayMs: 0 });
		const ctl = new AbortController();
		const it = api.watchThread("t1", { cursor: "boot1:7", signal: ctl.signal })[Symbol.asyncIterator]();
		const pending = it.next();
		await new Promise((r) => setTimeout(r, 5));
		ctl.abort();
		await pending;
		const first = v1.calls[0]!;
		assert.equal(first.opts.lastEventId, "boot1:7");
		assert.equal("from" in first.args, false);
		assert.equal("from" in first.opts, false);
	});

	it("a dropped stream resumes from the last cursor it saw", async () => {
		const v1 = fakeV1([
			{ frames: [{ id: "boot1:8", event: ev(8, { type: "turn-start", turnId: "a" }) }, { id: "boot1:9", event: ev(9, { type: "text-delta", turnId: "a", text: "x" }) }], then: "throw" },
			{ frames: [{ id: "boot1:10", event: ev(10, { type: "turn-end", turnId: "a", reason: "complete" }) }], then: "end" },
		]);
		const api = createSdkThreadApi(v1 as never, { reopenDelayMs: 0 });
		const ctl = new AbortController();
		const seen: number[] = [];
		for await (const e of api.watchThread("t1", { cursor: "boot1:7", signal: ctl.signal })) {
			seen.push((e as { id: number }).id);
			if (seen.length === 3) ctl.abort();
		}
		assert.deepEqual(seen, [8, 9, 10]);
		assert.equal(v1.calls[1]!.opts.lastEventId, "boot1:9");
	});
});

describe("runThreadWatch", () => {
	it("refetches the thread when the stream says resync, and applies the answer", async () => {
		const fetched: string[] = [];
		const api: ThreadApi = {
			listThreads: async () => [],
			getThreadFocus: async () => ({ workspace: null, itemId: null }),
			getThread: async (id) => { fetched.push(id); return { ...detail, lastEventId: 40 } as never; },
			async *watchThread() { yield { type: "resync" } as never; },
		};
		const details: number[] = [];
		await runThreadWatch({ api, id: "t1", onDetail: (d) => details.push(d.lastEventId), onEvent: () => {}, signal: new AbortController().signal });
		assert.deepEqual(fetched, ["t1", "t1"]); // the first load, then the resync
		assert.deepEqual(details, [40, 40]);
	});
});

describe("thread source switch", () => {
	const sdk = { tag: "sdk" } as unknown as ThreadApi;
	const old = { tag: "api" } as unknown as ThreadApi;
	it("console.thread-source selects the adapter, sdk by default", () => {
		assert.equal(selectThreadApi("api", { sdk, api: old }), old);
		assert.equal(selectThreadApi("sdk", { sdk, api: old }), sdk);
		assert.equal(threadSourceFrom(undefined), "sdk");
		assert.equal(threadSourceFrom("nonsense"), "sdk");
		assert.equal(threadSourceFrom("api"), "api");
	});
});
