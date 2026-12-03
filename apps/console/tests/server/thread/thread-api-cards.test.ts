/** The answer-card handler of the thread API, driven against the @wolfpack/client mock (which raises no cards). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MockConsoleClient } from "@wolfpack/client";
import { createThreadApi } from "../../../src/server/thread/thread-api.ts";

const ref = { id: "howler/home" };
const post = (body: unknown) => new Request("http://t/answer", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

describe("thread API: answerCard", () => {
	const api = createThreadApi(() => new MockConsoleClient({ delayMs: 0 }));

	it("400 when the body has no answers", async () => {
		assert.equal((await api.answerCard(ref, "c1", post({ nope: 1 }))).status, 400);
		assert.equal((await api.answerCard(ref, "c1", post("not json"))).status, 400);
	});

	it("404 for an unknown card", async () => {
		assert.equal((await api.answerCard(ref, "c1", post({ answers: { answer: { value: "x" } } }))).status, 404);
	});
});

describe("thread API: owner answered event", () => {
	type Call = { url: string; auth: string | null; body: { v: number; events: Array<Record<string, unknown>> } };
	const answer = () => new Request("http://t/answer", { method: "POST", headers: { Authorization: "Bearer dev-token" }, body: JSON.stringify({ answers: { q: { value: "a" } } }) });
	const withHub = (calls: Call[], answerCard: () => Promise<unknown>) =>
		createThreadApi(() => Object.assign(new MockConsoleClient({ delayMs: 0 }), { answerCard }), {
			env: { WOLFPACK_HUB_URL: "http://hub.test/" },
			fetch: (async (url: string, init: RequestInit) => (calls.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) }), new Response(null, { status: 202 }))) as typeof fetch,
		});

	it("posts an owner `answered` activity event to the hub with the caller's bearer after a card is answered", async () => {
		const calls: Call[] = [];
		const api = withHub(calls, async () => ({ messageId: "m", disposition: "started" }));
		assert.equal((await api.answerCard(ref, "c1", answer())).status, 200);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.url, "http://hub.test/v1/activity");
		assert.equal(calls[0]!.auth, "Bearer dev-token");
		const e = calls[0]!.body.events[0]!;
		assert.equal(calls[0]!.body.v, 1);
		assert.deepEqual({ actor: e.actor, verb: e.verb, target: e.target }, { actor: { kind: "owner" }, verb: "answered", target: { kind: "thread", id: "howler/home" } });
	});

	it("posts nothing when the answer fails", async () => {
		const calls: Call[] = [];
		const api = withHub(calls, async () => {
			throw new Error("boom");
		});
		assert.notEqual((await api.answerCard(ref, "c1", answer())).status, 200);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(calls.length, 0);
	});
});

describe("thread API: paged ask routes", () => {
	const paged = (over: object) => createThreadApi(() => Object.assign(new MockConsoleClient({ delayMs: 0 }), over));

	it("saveCardPage rejects a bad page number or answers, and passes goto and stepsKey through", async () => {
		const seen: unknown[] = [];
		const api = paged({ saveCardPage: async (...a: unknown[]) => void seen.push(a.slice(1)) });
		const put = (body: unknown) => new Request("http://t/draft", { method: "PUT", body: JSON.stringify(body) });
		assert.equal((await api.saveCardPage(ref, "c1", "-1", put({ answers: {} }))).status, 400);
		assert.equal((await api.saveCardPage(ref, "c1", "x", put({ answers: {} }))).status, 400);
		assert.equal((await api.saveCardPage(ref, "c1", "0", put({ answers: [] }))).status, 400);
		assert.equal((await api.saveCardPage(ref, "c1", "0", put({ answers: {}, goto: "x" }))).status, 400);
		assert.equal((await api.saveCardPage(ref, "c1", "1", put({ answers: { q: { value: "a" } }, goto: 0, stepsKey: "q" }))).status, 200);
		assert.deepEqual(seen, [["c1", 1, { q: { value: "a" } }, { goto: 0, stepsKey: "q" }]]);
	});

	it("submitCard passes answers, note and stepsKey through, and refuses a malformed note", async () => {
		const seen: unknown[] = [];
		const api = paged({ submitCard: async (_t: string, c: string, b: unknown) => (seen.push([c, b]), { done: true }) });
		assert.equal((await api.submitCard(ref, "c1", post({ answers: { q: { value: "a" } }, note: { text: "hi", attachments: ["a1"] }, stepsKey: "q" }))).status, 200);
		assert.equal((await api.submitCard(ref, "c1", post({ note: { text: 3 } }))).status, 400);
		assert.equal((await api.submitCard(ref, "c1", post({ answers: [] }))).status, 400);
		assert.deepEqual(seen, [["c1", { answers: { q: { value: "a" } }, note: { text: "hi", attachments: ["a1"] }, stepsKey: "q" }]]);
	});

	it("putCardNote validates the note; an empty note is accepted (it clears)", async () => {
		const seen: unknown[] = [];
		const api = paged({ putCardNote: async (_t: string, _c: string, n: unknown) => void seen.push(n) });
		const put = (body: unknown) => new Request("http://t/note", { method: "PUT", body: JSON.stringify(body) });
		assert.equal((await api.putCardNote(ref, "c1", put({ text: "x".repeat(4001) }))).status, 400);
		assert.equal((await api.putCardNote(ref, "c1", put({ attachments: "a" }))).status, 400);
		assert.equal((await api.putCardNote(ref, "c1", put({}))).status, 200);
		assert.equal((await api.putCardNote(ref, "c1", put({ text: "n", attachments: ["a1"] }))).status, 200);
		assert.deepEqual(seen, [{}, { text: "n", attachments: ["a1"] }]);
	});

	it("a conflict from the wolf is a 409 with code conflict", async () => {
		const api = paged({ submitCard: async () => { throw Object.assign(new Error("page moved"), { name: "ProtocolError", code: "conflict" }); } });
		const res = await api.submitCard(ref, "c1", post({}));
		assert.equal(res.status, 409);
		assert.equal(((await res.json()) as { code: string }).code, "conflict");
	});

	it("bindCardText rejects blank or non-string text and accepts real text", async () => {
		const api = paged({ bindCardText: async () => undefined });
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: "  " }))).status, 400);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: 3 }))).status, 400);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: "because" }))).status, 200);
	});
});

describe("thread API: bindCardText attachments", () => {
	it("passes attachment ids through, allows images without text, and refuses neither or a bad list", async () => {
		const seen: unknown[][] = [];
		const api = createThreadApi(() => Object.assign(new MockConsoleClient({ delayMs: 0 }), { bindCardText: async (_t: string, _c: string, _q: string, text: string, att?: string[]) => void seen.push([text, att]) }));
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: "why", attachments: ["a1"] }))).status, 200);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ attachments: ["a1", "a2"] }))).status, 200);
		assert.deepEqual(seen, [["why", ["a1"]], ["", ["a1", "a2"]]]);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: " ", attachments: [] }))).status, 400);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: "x", attachments: [3] }))).status, 400);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: "x", attachments: "a1" }))).status, 400);
	});
});

describe("thread API: bindCardText custom answers", () => {
	it("passes a multi question's picked and custom lists through, and refuses malformed lists", async () => {
		const seen: unknown[] = [];
		const api = createThreadApi(() => Object.assign(new MockConsoleClient({ delayMs: 0 }), { bindCardText: async (_t: string, _c: string, _q: string, _text: string, _att?: string[], multi?: unknown) => void seen.push(multi) }));
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ picked: ["a"], others: ["red", "blue"] }))).status, 200);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ picked: ["a"], others: [] }))).status, 200);
		assert.deepEqual(seen, [{ picked: ["a"], others: ["red", "blue"] }, { picked: ["a"], others: [] }]);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ picked: ["a"], others: "red" }))).status, 400);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ picked: [3], others: [] }))).status, 400);
	});
});

describe("thread API: bindCardText stepsKey", () => {
	it("passes the stepsKey through for text and for custom lists, and refuses a non-string", async () => {
		const seen: unknown[] = [];
		const api = createThreadApi(() => Object.assign(new MockConsoleClient({ delayMs: 0 }), { bindCardText: async (_t: string, _c: string, _q: string, _text: string, _att?: string[], _multi?: unknown, key?: string) => void seen.push(key) }));
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: "why", stepsKey: "k1" }))).status, 200);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ picked: [], others: ["x"], stepsKey: "k2" }))).status, 200);
		assert.deepEqual(seen, ["k1", "k2"]);
		assert.equal((await api.bindCardText(ref, "c1", "q1", post({ text: "why", stepsKey: 3 }))).status, 400);
	});
});

describe("thread API: skipCard", () => {
	const api = createThreadApi(() => new MockConsoleClient({ delayMs: 0 }));

	it("404 for an unknown card", async () => {
		assert.equal((await api.skipCard(ref, "c1")).status, 404);
	});
});

describe("thread API: card answers while a turn runs", () => {
	/** A client whose card routes ack a steer, as wolfd does mid-turn. */
	const steering = () => {
		const base = new MockConsoleClient({ delayMs: 0 });
		return Object.assign(base, {
			answerCard: async () => ({ messageId: "9", disposition: "steered" as const }),
			skipCard: async () => ({ messageId: "9", disposition: "steered" as const }),
		});
	};

	it("passes a steered ack through as 200 (not a 409 busy)", async () => {
		const api = createThreadApi(() => steering());
		const res = await api.answerCard(ref, "c1", post({ answers: { answer: { value: "x" } } }));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { messageId: "9", disposition: "steered" });
		const skip = await api.skipCard(ref, "c1");
		assert.equal(skip.status, 200);
		assert.equal(((await skip.json()) as { disposition: string }).disposition, "steered");
	});

	it("a card superseded mid-turn is still 404", async () => {
		const gone = Object.assign(new MockConsoleClient({ delayMs: 0 }), {
			answerCard: async () => {
				throw Object.assign(new Error("card c1"), { name: "NotFoundError" });
			},
		});
		const api = createThreadApi(() => gone);
		assert.equal((await api.answerCard(ref, "c1", post({ answers: { answer: { value: "x" } } }))).status, 404);
	});
});
