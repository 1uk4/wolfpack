/** Seam: src/systems/thread/api/fallback.ts (the /api adapter) against a fake fetch: URL shapes and SSE parsing. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createApiThreadApi } from "../../../src/systems/thread/api/index.ts";

const sse = (text: string) => new Response(new Blob([text]).stream(), { status: 200 });

describe("the /api fallback adapter", () => {
	it("reads the old routes with encoded ids and the wolf query", async () => {
		const urls: string[] = [];
		const api = createApiThreadApi((async (u: string) => { urls.push(u); return Response.json(u.includes("?wolf=") ? { threads: [{ id: "a/b" }] } : { id: "a/b" }); }) as never);
		assert.deepEqual(await api.listThreads("how ler"), [{ id: "a/b" }] as never);
		await api.getThread("a/b", { limit: 50 });
		assert.deepEqual(urls, ["/api/threads?wolf=how%20ler", "/api/threads/a%2Fb?limit=50"]);
	});

	it("parses SSE blocks into events, skips [DONE] and junk, and reopens from the last id", async () => {
		const reqs: { url: string; last?: string }[] = [];
		const bodies = [
			'id: 5\ndata: {"id":5,"type":"turn-start","turnId":"a"}\n\ndata: not json\n\nid: 6\ndata: {"id":6,"type":"turn-end","turnId":"a","reason":"complete"}\n\ndata: [DONE]\n\n',
			'id: 7\ndata: {"id":7,"type":"turn-start","turnId":"b"}\n\n',
		];
		let n = 0;
		const ctl = new AbortController();
		const fake = (async (url: string, init: { headers: Record<string, string> }) => {
			reqs.push({ url, ...(init.headers["Last-Event-ID"] ? { last: init.headers["Last-Event-ID"] } : {}) });
			return sse(bodies[n++]!);
		}) as never;
		const api = createApiThreadApi(fake, 0, async () => { if (n === 2) ctl.abort(); });
		const seen: number[] = [];
		for await (const e of api.watchThread("a/b", { signal: ctl.signal })) seen.push((e as { id: number }).id);
		assert.deepEqual(seen, [5, 6, 7]);
		assert.deepEqual(reqs, [{ url: "/api/threads/a%2Fb/stream" }, { url: "/api/threads/a%2Fb/stream", last: "6" }]);
	});
});
