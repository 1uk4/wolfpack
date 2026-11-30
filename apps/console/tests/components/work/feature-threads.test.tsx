/** Feature threads in the console: open one from a feature, list it beside home, route to it. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MockConsoleClient } from "@wolfpack/client";
import { WorkItemView } from "../../../components/work/work-item-page.tsx";
import { featureThreadWolves, foldWolfThreads, resolveThreadId, threadHref } from "../../../src/core/index.ts";
import { createThreadApi } from "../../../src/server/thread/thread-api.ts";

const feat = { id: "work-x-F", title: "Feat", kind: "feature", stage: "in_build", domain: "wolfpack", partOf: null, dependsOn: [], plan: "the plan", record: "", children: [] };
const post = (body: unknown) => new Request("http://t/api/wolves/howler/threads", { method: "POST", body: JSON.stringify(body) });

describe("opening a feature thread", () => {
	it("POST creates the feature thread, bound to the feature; the same feature returns the same thread", async () => {
		const api = createThreadApi(() => client);
		const client = new MockConsoleClient({ delayMs: 0 });
		const first = (await (await api.createThread("howler", post({ kind: "feature", workItemId: "work-x-F" }))).json()) as { id: string; kind: string; boundWorkItem: string };
		assert.equal(first.kind, "feature");
		assert.equal(first.boundWorkItem, "work-x-F");
		const again = (await (await api.createThread("howler", post({ kind: "feature", workItemId: "work-x-F" }))).json()) as { id: string };
		assert.equal(again.id, first.id);
		const list = ((await (await api.threads("howler")).json()) as { threads: { id: string; kind: string }[] }).threads;
		assert.deepEqual(list.map((t) => t.kind), ["home", "feature"]);
	});

	it("rejects anything but a feature with a work item id; an unknown wolf is 404", async () => {
		const client = new MockConsoleClient({ delayMs: 0 });
		const api = createThreadApi(() => client);
		assert.equal((await api.createThread("howler", post({ kind: "home" }))).status, 400);
		assert.equal((await api.createThread("howler", post({ kind: "feature" }))).status, 400);
		assert.equal((await api.createThread("howler", new Request("http://t", { method: "POST", body: "nope" }))).status, 400);
		assert.equal((await api.createThread("nobody", post({ kind: "feature", workItemId: "w" }))).status, 404);
	});

	it("a client that cannot create threads answers 501", async () => {
		const client = new MockConsoleClient({ delayMs: 0 });
		const bare = { ...client, listThreads: client.listThreads.bind(client) } as unknown as MockConsoleClient;
		(bare as { createThread?: unknown }).createThread = undefined;
		assert.equal((await createThreadApi(() => bare).createThread("howler", post({ kind: "feature", workItemId: "w" }))).status, 501);
	});

	it("the thread opens at its own route and is listed at the top level beside home", async () => {
		const client = new MockConsoleClient({ delayMs: 0 });
		const t = await client.createThread!("howler", { kind: "feature", workItemId: "work-x-F" });
		assert.equal(threadHref("howler", t.id), "/wolf/howler/thread/feature-work-x-F");
		assert.equal(resolveThreadId("howler", "feature-work-x-F", await client.listThreads("howler")), t.id);
		const rows = foldWolfThreads(null, [{ wolf: "howler", threads: await client.listThreads("howler") }]);
		assert.deepEqual(rows.map((r) => (r as { href: string }).href), ["/wolf/howler/thread/home", "/wolf/howler/thread/feature-work-x-F"]);
	});

	it("a feature thread takes turns like home", async () => {
		const api = createThreadApi(() => client);
		const client = new MockConsoleClient({ delayMs: 0 });
		const t = await client.createThread!("howler", { kind: "feature", workItemId: "work-x-F" });
		await client.submit(t.id, "hello");
		for await (const _ of client.watch(t.id));
		const detail = (await (await api.thread({ wolf: "howler", slug: "feature-work-x-F" })).json()) as { messages: { role: string }[] };
		assert.deepEqual(detail.messages.map((m) => m.role), ["user", "assistant"]);
	});
});

describe("the work page offers a thread for a feature", () => {
	it("a feature with wolves shows one button per wolf; a lone wolf says just 'Open thread'", () => {
		const one = renderToStaticMarkup(<WorkItemView id="work-x-F" state={{ kind: "ready", item: feat, parent: null, threadWolves: ["howler"] }} />);
		assert.match(one, /data-testid="open-feature-thread"/);
		assert.match(one, />Open thread</);
		const two = renderToStaticMarkup(<WorkItemView id="work-x-F" state={{ kind: "ready", item: feat, parent: null, threadWolves: ["howler", "alpha"] }} />);
		assert.match(two, /Open thread on howler/);
		assert.match(two, /Open thread on alpha/);
	});

	it("labels each wolf's button by its thread: go to the open one, reopen the closed one, open for none", () => {
		const html = renderToStaticMarkup(
			<WorkItemView id="work-x-F" state={{ kind: "ready", item: feat, parent: null, threadWolves: ["howler", "alpha", "bob"], threadButtons: [{ wolf: "alpha", state: "open", threadId: "t1" }, { wolf: "howler", state: "closed", threadId: "t2" }, { wolf: "bob", state: "none" }] }} />,
		);
		assert.match(html, /Go to thread on alpha/);
		assert.match(html, /Reopen thread on howler/);
		assert.match(html, /Open thread on bob/);
		assert.ok(html.indexOf("Go to thread on alpha") < html.indexOf("Reopen thread on howler"), "the live thread's wolf is first");
	});

	it("a task, a container, or no wolf online offers none", () => {
		const task = renderToStaticMarkup(<WorkItemView id="t" state={{ kind: "ready", item: { ...feat, id: "t", kind: "task" }, parent: null, threadWolves: [] }} />);
		assert.doesNotMatch(task, /open-feature-thread/);
		const none = renderToStaticMarkup(<WorkItemView id="work-x-F" state={{ kind: "ready", item: feat, parent: null, threadWolves: [] }} />);
		assert.doesNotMatch(none, /open-feature-thread/);
		const inbox = renderToStaticMarkup(<WorkItemView id="i" state={{ kind: "ready", item: { ...feat, container: true }, parent: null, threadWolves: ["howler"] }} />);
		assert.doesNotMatch(inbox, /open-feature-thread/);
	});

	it("offers Graduate (work-wolfpack-F85qPOc) only when the page found the item ready to graduate", () => {
		const ready = renderToStaticMarkup(<WorkItemView id="work-x-F" state={{ kind: "ready", item: { ...feat, stage: "shipped" }, parent: null, graduate: { assignee: "alpha", ready: true, reason: "" } }} />);
		assert.match(ready, /data-testid="graduate-button"/);
		const notReady = renderToStaticMarkup(<WorkItemView id="work-x-F" state={{ kind: "ready", item: feat, parent: null, graduate: { assignee: "alpha", ready: false, reason: "not shipped yet" } }} />);
		assert.doesNotMatch(notReady, /graduate-button/);
		const plain = renderToStaticMarkup(<WorkItemView id="work-x-F" state={{ kind: "ready", item: feat, parent: null }} />);
		assert.doesNotMatch(plain, /graduate-button/);
	});

	it("targets: online wolves, the librarian last", () => {
		const wolves = [
			{ name: "librarian", status: "online", librarian: true },
			{ name: "howler", status: "busy" },
			{ name: "gone", status: "offline" },
		];
		assert.deepEqual(featureThreadWolves(wolves), ["howler", "librarian"]);
		assert.deepEqual(featureThreadWolves([]), []);
	});
});
