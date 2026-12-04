/** Seam: src/systems/thread/views (ThreadsRoute): #/threads and #/threads?id= render from a fake ThreadApi, in a DOM. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const mem = new Map<string, string>();
const localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { window: Object.assign(dom.window, { localStorage }), document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, localStorage, ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });

const { ThreadsRoute } = await import("../../../src/systems/thread/views/index.ts");
const { ThreadProviders } = await import("../../helpers/thread-providers.tsx");
type Api = Parameters<typeof ThreadsRoute>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
});

const detail = {
	id: "howler/f1", wolf: "howler", kind: "feature", title: "Fix the lamp", busy: false, lastEventId: 3,
	messages: [{ id: "m1", role: "user", text: "please fix it", at: "2026-12-03T09:00:00.000Z" }],
	pendingCards: [{ callId: "k1", threadId: "howler/f1", card: { tool: "ask", title: "Which lamp?", fields: [] } }],
};
const api: Api = {
	snapshotFirst: false,
	listThreads: async () => [{ id: "howler/f1", wolf: "howler", kind: "feature", title: "Fix the lamp", status: "needs-you" }] as never,
	getThread: async () => detail as never,
	getThreadFocus: async () => ({ workspace: null, itemId: null }),
	submit: async () => ({ messageId: "m", disposition: "started" }) as never,
	abort: async () => {},
	answerCard: async () => ({}),
	skipCard: async () => ({}),
	async *watchThread(_id, o) { o?.onState?.("live"); await new Promise(() => {}); },
};

async function show(hash: string): Promise<string> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => { root!.render(<ThreadProviders><ThreadsRoute api={api} hash={hash} /></ThreadProviders>); await tick(); });
	return host.textContent ?? "";
}

describe("thread pages", () => {
	it("#/threads lists the threads with a link to each", async () => {
		const text = await show("#/threads");
		assert.match(text, /Fix the lamp/);
		assert.match(document.querySelector("a[href^='#/threads?id=']")?.getAttribute("href") ?? "", /^#\/threads\?id=howler%2Ff1$/);
	});

	it("#/threads?id= shows the transcript, the cards-waiting banner and the live badge", async () => {
		const text = await show("#/threads?id=howler%2Ff1");
		assert.match(text, /please fix it/);
		assert.match(text, /1 card waiting/);
		assert.match(text, /Live/);
	});
});
