/** Seam: ThreadPageHost / useThreadPageEffects: a kept (hidden) thread page touches nothing outside itself, and shows again at once. Fake ThreadApi, in a DOM. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver, scrollY: 0, innerWidth: 1200 });

const { ThreadPageHost } = await import("../../../src/systems/thread/views/ThreadPageHost.tsx");
const { useThreadPageEffects } = await import("../../../src/systems/thread/views/useThreadPageEffects.ts");
const { ThreadProviders } = await import("../../helpers/thread-providers.tsx");
const { hasPagePendingAsk } = await import("../../../src/shared/thread/page-pending.ts");
const { getViewerState, resetViewerCache } = await import("../../../src/shared/viewer/viewer-store.ts");
const { sessionEntry } = await import("../../../src/systems/thread/model/session-registry.ts");
type Api = Parameters<typeof ThreadPageHost>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	resetViewerCache();
});

const paged = (id: string) => ({ callId: `c-${id}`, threadId: id, raisedAt: "2026-12-03T09:00:00.000Z", card: { tool: "ask", paged: true, steps: [{ fields: ["q"] }], fields: [{ id: "q", kind: "free-text", label: "Why?" }] } });
const detailOf = (id: string) => ({ id, wolf: "howler", kind: "feature", title: `Thread ${id}`, busy: false, lastEventId: 3, messages: [{ id: `m-${id}`, role: "user", text: `hello ${id}`, at: "2026-12-03T09:00:00.000Z" }], pendingCards: [paged(id)] });
const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) { o?.onState?.("live"); await new Promise(() => {}); };
const api: Api = {
	snapshotFirst: false,
	listThreads: async () => [],
	getThread: async (id: string) => detailOf(id) as never,
	getThreadFocus: async () => ({ workspace: null, itemId: null }),
	submit: async () => ({ messageId: "m", disposition: "started" }) as never,
	abort: async () => {},
	answerCard: async () => ({}),
	skipCard: async () => ({}),
	watchThread: never as Api["watchThread"],
};

describe("kept thread pages", () => {
	it("a page left behind withdraws its bar badge and tint, and comes back at once without a skeleton, on the same session", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		const show = async (id: string) => { await act(async () => { root!.render(<ThreadProviders><ThreadPageHost api={api} id={id} hash="" /></ThreadProviders>); await tick(); }); };
		await show("howler/a");
		const sessionA = sessionEntry(api, "howler/a").session;
		assert.equal(hasPagePendingAsk("howler", "howler/a"), true);
		await show("howler/b");
		assert.equal(hasPagePendingAsk("howler", "howler/a"), false, "the hidden page's badge is withdrawn");
		assert.equal(hasPagePendingAsk("howler", "howler/b"), true);
		assert.equal(host.querySelectorAll("[data-testid='thread-page']").length, 2, "the left page stays mounted");
		await act(async () => { root!.render(<ThreadProviders><ThreadPageHost api={api} id="howler/a" hash="" /></ThreadProviders>); });
		assert.equal(host.querySelector("[data-testid='thread-skeleton']"), null, "no skeleton on the first frame of the revisit");
		assert.match(host.textContent ?? "", /hello howler\/a/);
		assert.equal(sessionEntry(api, "howler/a").session, sessionA);
		assert.equal(hasPagePendingAsk("howler", "howler/a"), true, "badge returns on reveal");
		assert.equal(hasPagePendingAsk("howler", "howler/b"), false);
	});
});

describe("useThreadPageEffects while hidden", () => {
	const view = { type: "view", objectId: "o1", rev: 1, data: { kind: "work", id: "w1" } } as never;
	function Probe({ active, blocks, status }: { active: boolean; blocks: never[]; status: string }) {
		useThreadPageEffects({ id: "howler/t", active, canvasBg: "red", blocks, messages: [], status, wolf: "howler", boundTask: undefined, taskHidden: false, pagedPending: true, onTaskPinApplied: () => {} });
		return null;
	}
	const mount = async (props: { active: boolean; blocks: never[]; status: string }) => {
		if (!root) { const h = document.createElement("div"); document.body.appendChild(h); root = createRoot(h); }
		await act(async () => root!.render(<Probe {...props} />));
	};

	it("sets no tint, badge or key handler, and a show_view arriving meanwhile does not open the viewer, even on reveal", async () => {
		const keys: string[] = [];
		const add = document.addEventListener.bind(document);
		document.addEventListener = ((t: string, ...r: unknown[]) => { keys.push(t); return (add as (...a: unknown[]) => void)(t, ...r); }) as never;
		try {
			await mount({ active: false, blocks: [], status: "streaming" });
			await mount({ active: false, blocks: [view], status: "streaming" });
			assert.equal(document.documentElement.style.getPropertyValue("--wp-canvas-bg"), "");
			assert.equal(hasPagePendingAsk("howler", "howler/t"), false);
			assert.equal(keys.includes("keydown"), false);
			await mount({ active: true, blocks: [view], status: "streaming" });
			assert.equal(getViewerState("howler", "howler/t").stack.length, 0, "the arrival was seen while hidden: revealing does not replay it");
			assert.equal(document.documentElement.style.getPropertyValue("--wp-canvas-bg"), "red");
			assert.equal(hasPagePendingAsk("howler", "howler/t"), true);
			assert.equal(keys.includes("keydown"), true);
		} finally {
			document.addEventListener = add;
		}
	});
});
