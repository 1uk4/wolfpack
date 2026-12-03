import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HubEventSchema, MemoryEventSchema } from "@wolfpack/protocol";
import { createEventHub, DEFAULT_TOPIC_TYPES, type OpenArgs } from "../../src/shared/events/hub.ts";
import { enabledTopics } from "../../src/shared/events/topics.ts";

/** A stand-in for the SDK stream: every open() is one connection the test feeds, ends or fails by hand. */
function fakeStream() {
	const opens: OpenArgs[] = [];
	const feeds: Array<{ push(id: string | undefined, ev: unknown): void; end(): void; fail(e: unknown): void }> = [];
	const open = (a: OpenArgs): AsyncIterable<unknown> => {
		opens.push(a);
		const queue: Array<{ ev?: unknown; done?: true; err?: unknown }> = [];
		let wake: (() => void) | undefined;
		const put = (x: (typeof queue)[number]) => { queue.push(x); wake?.(); };
		feeds.push({
			push: (id, ev) => { if (id) a.onEventId(id); put({ ev }); },
			end: () => put({ done: true }),
			fail: (err) => put({ err }),
		});
		return {
			async *[Symbol.asyncIterator]() {
				for (;;) {
					while (queue.length === 0) await new Promise<void>((r) => { wake = r; a.signal.addEventListener("abort", () => r(), { once: true }); });
					if (a.signal.aborted) return;
					const x = queue.shift()!;
					if (x.err) throw x.err;
					if (x.done) return;
					yield x.ev;
				}
			},
		};
	};
	return { open, opens, feeds };
}
// Topics whose hub event does not exist yet (F11/F15 add them): the only values allowed that are not protocol literals.
const NOT_YET_EMITTED = new Set(["pack.activity", "pack.machines", "updates.status"]);

describe("default topic types", () => {
	it("maps every topic to a protocol event type, and each not-yet-emitted topic to its own name", () => {
		const literals = new Set<string>([...HubEventSchema.options, ...MemoryEventSchema.options].map((o) => o.shape.type.value));
		for (const [topic, types] of Object.entries(DEFAULT_TOPIC_TYPES)) {
			for (const t of types) assert.ok(literals.has(t) || NOT_YET_EMITTED.has(t), `${topic}: ${t} is not a protocol event type`);
		}
		for (const topic of NOT_YET_EMITTED) assert.deepEqual(DEFAULT_TOPIC_TYPES[topic], [topic]);
	});
});

const tick = () => new Promise((r) => setTimeout(r, 5));
const m = (id: string, required: boolean, topics: string[], consumes: Array<{ system: string; topic: string }> = []) =>
	({ id, required, topics, consumes }) as never;

describe("event hub", () => {
	it("delivers each event only to subscribers of its topic", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		const work: string[] = [];
		const act: string[] = [];
		hub.subscribe("work.items", (e) => work.push(e.type));
		hub.subscribe("pack.activity", (e) => act.push(e.type));
		assert.equal(s.opens.length, 2);
		s.feeds[1]!.push("b:1", { type: "work.changed" });
		s.feeds[1]!.push("b:2", { type: "pack.activity" });
		await tick();
		assert.deepEqual(work, ["work.changed"]);
		assert.deepEqual(act, ["pack.activity"]);
		hub.close();
	});

	it("asks the hub for exactly the subscribed topics and nothing without a subscriber", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		assert.equal(s.opens.length, 0);
		const off = hub.subscribe("pack.activity", () => {});
		assert.equal(s.opens[0]!.types, "pack.activity");
		off();
		assert.deepEqual(hub.activeTopics(), []);
		assert.ok(s.opens[0]!.signal.aborted);
		hub.close();
	});

	it("resumes from the last id after the stream ends and after the topics change", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open, retryBaseMs: 1 });
		hub.subscribe("work.items", () => {});
		s.feeds[0]!.push("b:7", { type: "work.changed" });
		await tick();
		s.feeds[0]!.end();
		await tick();
		await tick();
		assert.equal(s.opens.length, 2);
		assert.equal(s.opens[1]!.lastEventId, "b:7");
		s.feeds[1]!.push("b:9", undefined);
		hub.subscribe("pack.activity", () => {});
		assert.equal(s.opens.length, 3);
		assert.equal(s.opens[2]!.types, "pack.activity,work-graduated,work-request-changed,work.changed");
		hub.close();
	});

	it("reopens without a cursor and tells subscribers to re-read when the topics change", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		let resyncs = 0;
		hub.subscribe("work.items", () => {}, { onResync: () => resyncs++ });
		s.feeds[0]!.push("b:9", { type: "work.changed" });
		await tick();
		hub.subscribe("pack.activity", () => {});
		assert.equal(s.opens.length, 2);
		assert.equal(s.opens[1]!.lastEventId, undefined);
		assert.equal(resyncs, 1);
		hub.close();
	});

	it("reconnects with the last id after the stream throws", async () => {
		const s = fakeStream();
		const errors: unknown[] = [];
		const hub = createEventHub({ open: s.open, retryBaseMs: 1, onError: (e) => errors.push(e) });
		hub.subscribe("work.items", () => {});
		s.feeds[0]!.push("b:3", { type: "work.changed" });
		await tick();
		s.feeds[0]!.fail(new Error("gave up"));
		await tick();
		await tick();
		assert.equal(errors.length, 1);
		assert.equal(s.opens.length, 2);
		assert.equal(s.opens[1]!.lastEventId, "b:3");
		hub.close();
	});

	it("tells subscribers to re-read on resync", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		let topicResyncs = 0;
		let globalResyncs = 0;
		const seen: string[] = [];
		hub.subscribe("work.items", (e) => seen.push(e.type), { onResync: () => topicResyncs++ });
		hub.onResync(() => globalResyncs++);
		s.feeds[0]!.push("b:1", { type: "resync" });
		await tick();
		assert.deepEqual([topicResyncs, globalResyncs, seen], [1, 1, []]);
		hub.close();
	});

	it("drops a topic that is not allowed and reopens when it becomes allowed", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		hub.setAllowedTopics(new Set(["work.items"]));
		hub.subscribe("pack.activity", () => {});
		hub.subscribe("work.items", () => {});
		assert.deepEqual(hub.activeTopics(), ["work.items"]);
		hub.setAllowedTopics(new Set(["work.items", "pack.activity"]));
		assert.deepEqual(hub.activeTopics(), ["pack.activity", "work.items"]);
		hub.close();
	});

	it("pauses on a 401 and reopens with the last id when resume is called", async () => {
		const s = fakeStream();
		const errors: unknown[] = [];
		const hub = createEventHub({ open: s.open, retryBaseMs: 1, onError: (e) => errors.push(e) });
		hub.subscribe("work.items", () => {});
		s.feeds[0]!.push("b:4", { type: "work.changed" });
		await tick();
		s.feeds[0]!.fail(Object.assign(new Error("401"), { status: 401 }));
		await tick();
		await tick();
		assert.equal(errors.length, 1);
		assert.equal(s.opens.length, 1);
		hub.resume();
		assert.equal(s.opens.length, 2);
		assert.equal(s.opens[1]!.lastEventId, "b:4");
		hub.close();
	});
});

describe("event hub pause rules", () => {
	const fail401 = () => Object.assign(new Error("401"), { status: 401 });

	it("stays paused through a new subscribe after a 401 and reopens only on resume", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open, retryBaseMs: 1 });
		hub.subscribe("work.items", () => {});
		s.feeds[0]!.fail(fail401());
		await tick();
		hub.subscribe("pack.activity", () => {});
		await tick();
		assert.equal(s.opens.length, 1);
		hub.resume();
		assert.equal(s.opens.length, 2);
		hub.close();
	});

	it("pauses on any non-retryable 4xx and reports it, but retries network errors and 5xx", async () => {
		const s = fakeStream();
		const errors: unknown[] = [];
		const hub = createEventHub({ open: s.open, retryBaseMs: 1, onError: (e) => errors.push(e) });
		hub.subscribe("work.items", () => {});
		s.feeds[0]!.fail(Object.assign(new Error("503"), { status: 503 }));
		await tick();
		await tick();
		assert.equal(s.opens.length, 2);
		s.feeds[1]!.fail(new TypeError("Failed to fetch"));
		await tick();
		await tick();
		assert.equal(s.opens.length, 3);
		s.feeds[2]!.fail(Object.assign(new Error("403"), { status: 403 }));
		await tick();
		await tick();
		assert.equal(s.opens.length, 3);
		assert.equal(errors.length, 3);
		hub.close();
	});

	it("opens without a cursor and tells subscribers to re-read when the topics shrink to none and then grow back", async () => {
		const s = fakeStream();
		const hub = createEventHub({ open: s.open });
		let resyncs = 0;
		hub.subscribe("work.items", () => {}, { onResync: () => resyncs++ });
		s.feeds[0]!.push("b:7", { type: "work.changed" });
		await tick();
		hub.setAllowedTopics(new Set());
		assert.deepEqual(hub.activeTopics(), []);
		hub.setAllowedTopics(null);
		assert.equal(s.opens.length, 2);
		assert.equal(s.opens[1]!.lastEventId, undefined);
		assert.equal(resyncs, 1);
		hub.close();
	});
});

describe("enabledTopics", () => {
	const systems = [
		m("pack", true, ["pack.activity", "pack.machines"]),
		m("work", true, ["work.items"]),
		m("memory", false, ["memory.observations"]),
		m("graph", false, [], [{ system: "pack", topic: "pack.activity" }]),
	];
	it("stops the topics of a system that is off", () => {
		assert.deepEqual([...enabledTopics(systems, ["memory" as never])].sort(), ["pack.activity", "pack.machines", "work.items"]);
	});
	it("keeps a consumed topic while its consumer is on, even when the owner is off", () => {
		const owner = [m("pack", false, ["pack.activity"]), systems[3]!];
		assert.deepEqual([...enabledTopics(owner, ["pack" as never])], ["pack.activity"]);
		assert.deepEqual([...enabledTopics(owner, ["pack" as never, "graph" as never])], []);
	});
	it("never switches a required system off", () => {
		assert.ok(enabledTopics(systems, ["work" as never]).has("work.items"));
	});
});
