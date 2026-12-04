/** Seam: ThreadPage close and reopen (TH-01.9, 01.14, 01.16, TH-05.3): the header menu, the closed notice in place of the composer, Stop while a turn runs, refetch after the write. Fake ThreadApi, in a DOM. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver, scrollY: 0 });

const { ThreadPage } = await import("../../../src/systems/thread/views/index.ts");
type Api = Parameters<typeof ThreadPage>[0]["api"];
type Deps = NonNullable<Parameters<typeof ThreadPage>[0]["composer"]>;

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

const base = { id: "howler/f1", wolf: "howler", kind: "feature", title: "Fix the lamp", busy: false, lastEventId: 3, messages: [{ id: "m1", role: "user", text: "please fix it", at: "2026-12-03T09:00:00.000Z" }], pendingCards: [] };
const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) { o?.onState?.("live"); await new Promise(() => {}); };

/** A thread whose closed flag follows the writes the page makes. */
function fake(start: object, opts: { failUpdate?: string } = {}) {
	let state: Record<string, unknown> = { ...base, ...start };
	const calls = { update: [] as unknown[], abort: 0, get: 0 };
	const api: Api = {
		snapshotFirst: false,
		listThreads: async () => [],
		getThread: (async () => { calls.get++; return state; }) as unknown as Api["getThread"],
		getThreadFocus: async () => ({ workspace: null, itemId: null }),
		submit: async () => ({ messageId: "m", disposition: "started" }) as never,
		abort: async () => { calls.abort++; },
		answerCard: async () => ({}),
		skipCard: async () => ({}),
		watchThread: never as Api["watchThread"],
		update: (async (_id: string, patch: { closed?: boolean }) => {
			calls.update.push(patch);
			if (opts.failUpdate) throw new Error(opts.failUpdate);
			if (patch.closed === true) state = { ...state, closed: true, closedReason: "Closed by you" };
			if (patch.closed === false) { const { closed: _c, closedReason: _r, ...rest } = state; state = rest; }
			return state;
		}) as never,
	};
	return { api, calls };
}
const deps: Deps = { draftPort: { read: async () => null, write: async () => {} }, updateSettings: async () => ({}) };

async function show(api: Api): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => { root!.render(<ThreadPage api={api} id="howler/f1" composer={deps} />); await tick(); await tick(); });
	return host;
}
const press = async (el: Element | null) => { assert.ok(el, "control missing"); await act(async () => { (el as HTMLElement).click(); await tick(); await tick(); }); };
const byLabel = (host: ParentNode, label: string) => host.querySelector(`[aria-label='${label}']`);
const menuItem = (host: ParentNode, text: string) => Array.from(host.querySelectorAll("[role='menuitem']")).find((e) => (e.textContent ?? "").trim() === text) ?? null;

describe("close and reopen", () => {
	it("closes from the header menu: writes closed, refetches, and swaps the composer for the notice", async () => {
		const { api, calls } = fake({});
		const host = await show(api);
		assert.ok(host.querySelector("textarea"));
		const before = calls.get;
		await press(byLabel(host, "Thread actions"));
		await press(menuItem(host, "Close thread"));
		assert.deepEqual(calls.update, [{ closed: true }]);
		assert.ok(calls.get > before, "detail read again");
		assert.equal(host.querySelector("textarea"), null);
		assert.match(host.querySelector("[data-testid='closed-notice']")?.textContent ?? "", /Closed by you/);
	});

	it("reopens a thread closed by the owner and brings the composer back", async () => {
		const { api, calls } = fake({ closed: true, closedReason: "Closed by you" });
		const host = await show(api);
		assert.equal(host.querySelector("textarea"), null);
		await press(Array.from(host.querySelectorAll("[data-testid='closed-notice'] button")).find((b) => b.textContent === "Reopen") ?? null);
		assert.deepEqual(calls.update, [{ closed: false }]);
		assert.ok(host.querySelector("textarea"));
		assert.equal(host.querySelector("[data-testid='closed-notice']"), null);
	});

	it("offers no Reopen on a thread closed for another reason", async () => {
		const { api } = fake({ closed: true, closedReason: "Feature graduated" });
		const host = await show(api);
		const notice = host.querySelector("[data-testid='closed-notice']")?.textContent ?? "";
		assert.match(notice, /Feature graduated/);
		assert.doesNotMatch(notice, /Reopen/);
		await press(byLabel(host, "Thread actions"));
		assert.equal(menuItem(host, "Reopen"), null);
	});

	it("keeps Stop on a closed thread while a turn runs", async () => {
		const { api, calls } = fake({ closed: true, closedReason: "Closed by you", busy: true });
		const host = await show(api);
		await press(Array.from(host.querySelectorAll("[data-testid='closed-notice'] button")).find((b) => /Stop/.test(b.textContent ?? "")) ?? null);
		assert.equal(calls.abort, 1);
	});

	it("shows the failure in plain words and re-enables the menu", async () => {
		const { api } = fake({}, { failUpdate: "The wolf is offline" });
		const host = await show(api);
		await press(byLabel(host, "Thread actions"));
		await press(menuItem(host, "Close thread"));
		assert.match(host.querySelector("[role='alert']")?.textContent ?? "", /The wolf is offline/);
		assert.ok(host.querySelector("textarea"));
		assert.equal((byLabel(host, "Thread actions") as HTMLButtonElement).disabled, false);
	});
});
