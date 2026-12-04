/** Seam: ThreadPage sub-agent strip and modal (TH-19.1, 19.5, 19.10): rows for active children, the child's read-only transcript in a dialog. Fake ThreadApi, in a DOM. */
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
const { ThreadProviders } = await import("../../helpers/thread-providers.tsx");
type Api = Parameters<typeof ThreadPage>[0]["api"];

const tick = () => new Promise((r) => setTimeout(r, 20));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

const at = "2026-12-03T09:00:00.000Z";
const parent = { id: "howler/f1", wolf: "howler", kind: "feature", title: "Fix the lamp", busy: false, lastEventId: 3, messages: [{ id: "m1", role: "user", text: "please fix it", at }], pendingCards: [] };
const childDetail = { id: "howler/sub-1", wolf: "howler", kind: "subagent", title: "Wire check", busy: false, lastEventId: 1, messages: [{ id: "c1", role: "user", text: "check the wiring", at }, { id: "c2", role: "assistant", text: "Wiring is fine.", at }], pendingCards: [] };
const kid = (id: string, title: string, state: string, extra: object = {}) => ({ id, wolf: "howler", kind: "subagent", title, parentThreadId: "howler/f1", state, startedAt: at, ...extra });

const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) { o?.onState?.("live"); await new Promise(() => {}); };
const apiWith = (children: unknown[] | null): Api => ({
	snapshotFirst: false,
	listThreads: async () => [],
	getThread: (async (id: string) => (id === "howler/sub-1" ? childDetail : parent)) as Api["getThread"],
	getThreadFocus: async () => ({ workspace: null, itemId: null }),
	submit: async () => ({ messageId: "m", disposition: "started" }) as never,
	abort: async () => {},
	answerCard: async () => ({}),
	skipCard: async () => ({}),
	watchThread: never as Api["watchThread"],
	...(children ? { listChildren: async () => children as never } : {}),
});

async function show(api: Api): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => { root!.render(<ThreadProviders><ThreadPage api={api} id="howler/f1" /></ThreadProviders>); await tick(); await tick(); await tick(); });
	return host;
}

describe("sub-agent strip", () => {
	it("lists active children with their state and leaves settled ones out", async () => {
		const host = await show(apiWith([kid("howler/sub-1", "Wire check", "running"), kid("howler/sub-2", "Paint", "queued", { queuePosition: 2 }), kid("howler/sub-3", "Old job", "done", { finishedAt: at })]));
		const rows = Array.from(host.querySelectorAll("[data-testid='subagent-row']")).map((r) => r.textContent ?? "");
		assert.equal(rows.length, 2);
		assert.match(rows[0]!, /Wire check.*running/);
		assert.match(rows[1]!, /Paint.*queued #2/);
		assert.doesNotMatch(host.textContent ?? "", /Old job/);
	});

	it("shows no strip when the source cannot list children", async () => {
		const host = await show(apiWith(null));
		assert.equal(host.querySelector("[data-testid='subagent-strip']"), null);
	});

	it("a delivery's title opens its child, even a settled one the strip no longer lists", async () => {
		const delivery = { id: "m2", role: "user", text: 'Sub-agent "Wire check" completed after 7s\n\nWiring is fine.\n\n[delivery d1]', at };
		const api = { ...apiWith([kid("howler/sub-1", "Wire check", "done", { finishedAt: at })]), getThread: (async (id: string) => (id === "howler/sub-1" ? childDetail : { ...parent, messages: [...parent.messages, delivery] })) as Api["getThread"] };
		const host = await show(api);
		for (let i = 0; i < 40 && !host.querySelector("[data-testid='subagent-message-title']"); i++) await act(async () => { await tick(); });
		await act(async () => { (host.querySelector("[data-testid='subagent-message-title']") as HTMLElement).click(); await tick(); await tick(); });
		assert.match(document.querySelector("[role='dialog']")?.textContent ?? "", /check the wiring/);
	});

	it("opens the child's transcript read-only in a dialog and closes it again", async () => {
		const host = await show(apiWith([kid("howler/sub-1", "Wire check", "running")]));
		for (let i = 0; i < 40 && !host.querySelector("[data-testid='subagent-row']"); i++) await act(async () => { await tick(); });
		await act(async () => { (host.querySelector("[data-testid='subagent-row']") as HTMLElement).click(); await tick(); await tick(); });
		const dialog = document.querySelector("[role='dialog']") as HTMLElement;
		assert.match(dialog.textContent ?? "", /Wire check/);
		assert.match(dialog.textContent ?? "", /check the wiring/);
		assert.match(dialog.textContent ?? "", /Wiring is fine\./);
		assert.equal(dialog.querySelector("textarea"), null);
		await act(async () => { (dialog.querySelector("[aria-label='Close']") as HTMLElement).click(); await tick(); });
		assert.equal(document.querySelector("[role='dialog']"), null);
	});
});
