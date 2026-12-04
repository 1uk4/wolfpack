/** Seam: ThreadPage context chip and Compact (TH-02.3, TH-02.7): the chip text, Compact's call and errors, disabled while a turn runs or compacting, context read again after the action. Fake ThreadApi, in a DOM. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
Object.assign(globalThis, { requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0), cancelAnimationFrame: (h: number) => clearTimeout(h) });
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

const base = { id: "howler/f1", wolf: "howler", kind: "feature", title: "Fix the lamp", busy: false, lastEventId: 3, messages: [{ id: "m1", role: "user", text: "please fix it", at: "2026-12-03T09:00:00.000Z" }], pendingCards: [] };
const never = async function* (_id: string, o?: { onState?: (s: "live") => void }) { o?.onState?.("live"); await new Promise(() => {}); };
const ctx0 = { tokens: 38_000, window: 200_000, startAt: 150_000, compactions: { count: 1 }, compacting: false };

function fake(opts: { busy?: boolean; contexts?: object[]; failCompact?: string; watch?: Api["watchThread"] } = {}) {
	const calls = { compact: 0, context: 0 };
	const contexts = opts.contexts ?? [ctx0];
	const api: Api = {
		snapshotFirst: false,
		listThreads: async () => [],
		getThread: (async () => ({ ...base, busy: opts.busy === true })) as unknown as Api["getThread"],
		getThreadFocus: async () => ({ workspace: null, itemId: null }),
		submit: async () => ({ messageId: "m", disposition: "started" }) as never,
		abort: async () => {},
		answerCard: async () => ({}),
		skipCard: async () => ({}),
		watchThread: opts.watch ?? (never as Api["watchThread"]),
		getContext: (async () => contexts[Math.min(calls.context++, contexts.length - 1)]) as never,
		compact: (async () => { calls.compact++; if (opts.failCompact) throw new Error(opts.failCompact); return { accepted: true }; }) as never,
	};
	return { api, calls };
}

async function show(api: Api): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => { root!.render(<ThreadProviders><ThreadPage api={api} id="howler/f1" /></ThreadProviders>); await tick(); await tick(); });
	return host;
}
const chip = (host: ParentNode) => host.querySelector("[data-testid='context-chip']");
const compactBtn = (host: ParentNode) => host.querySelector("[aria-label='Compact the context']") as HTMLButtonElement | null;
const press = async (el: Element | null) => { assert.ok(el, "control missing"); await act(async () => { (el as HTMLElement).click(); await tick(); await tick(); }); };

describe("context chip and Compact", () => {
	it("shows the tokens and percent, and Compact starts a compaction then reads the context again", async () => {
		const { api, calls } = fake();
		const host = await show(api);
		assert.equal(chip(host)?.textContent, "38k tokens · 19%");
		const reads = calls.context;
		await press(compactBtn(host));
		assert.equal(calls.compact, 1);
		assert.ok(calls.context > reads, "context read again after Compact");
	});

	it("reads the context again when a turn ends", async () => {
		let end!: () => void;
		const ended = new Promise<void>((r) => { end = r; });
		const env = (id: number) => ({ id, threadId: "howler/f1", at: "2026-12-03T09:00:01.000Z", actor: "wolf" });
		const watch = (async function* (_id: string, o?: { onState?: (s: "live") => void }) {
			o?.onState?.("live");
			yield { ...env(4), type: "turn-start", turnId: "a" } as never;
			await ended;
			yield { ...env(5), type: "turn-end", turnId: "a", reason: "completed" } as never;
			await new Promise(() => {});
		}) as Api["watchThread"];
		const { api, calls } = fake({ contexts: [ctx0, ctx0, { ...ctx0, tokens: 60_000 }], watch });
		const host = await show(api);
		assert.equal(compactBtn(host)?.disabled, true, "the turn is running");
		await act(async () => { end(); await tick(); await tick(); });
		assert.equal(chip(host)?.textContent, "60k tokens · 30%");
		assert.equal(compactBtn(host)?.disabled, false);
		assert.ok(calls.context >= 3);
	});

	it("disables Compact while a turn runs", async () => {
		const { api } = fake({ busy: true });
		const host = await show(api);
		assert.equal(compactBtn(host)?.disabled, true);
	});

	it("shows progress while compacting, with Compact disabled", async () => {
		const { api } = fake({ contexts: [{ ...ctx0, compacting: true }] });
		const host = await show(api);
		assert.match(host.querySelector("[data-testid='context-bar']")?.textContent ?? "", /Compacting/);
		assert.equal(compactBtn(host)?.disabled, true);
	});

	it("says in plain words when the last compaction failed", async () => {
		const { api } = fake({ contexts: [{ ...ctx0, compactError: "model overloaded" }] });
		const host = await show(api);
		assert.match(host.querySelector("[role='alert']")?.textContent ?? "", /Compaction failed: model overloaded/);
	});

	it("shows the reason when Compact is refused and enables it again", async () => {
		const { api } = fake({ failCompact: "A turn is already running" });
		const host = await show(api);
		await press(compactBtn(host));
		assert.match(host.querySelector("[role='alert']")?.textContent ?? "", /A turn is already running/);
		assert.equal(compactBtn(host)?.disabled, false);
	});
});
