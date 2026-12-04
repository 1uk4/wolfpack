/** The Activity panel on the graph overlay slot: live lines, hover ring and replay through the host, tabs, and the Memory tab's single read. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: Object.assign(dom.window, { innerWidth: 1200, location: { hash: "" } }),
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { ActivityPanel } = await import("../../../src/systems/activity/views/ActivityPanel.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../../../src/shared/query/query-client.ts");
const { RuntimeContext } = await import("../../../src/shared/app/app.tsx");
const { EventHubProvider } = await import("../../../src/shared/events/index.ts");
const { createEventHub } = await import("../../../src/shared/events/hub.ts");

let root: Root | null = null;
afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

const tick = () => new Promise((r) => setTimeout(r, 15));
const event = (id: string, verb: string, extra: Record<string, unknown> = {}) => ({ v: 1, id, pack: "p", ts: Date.now(), ttlMs: 60_000, actor: { kind: "wolf", wolf: "howler", threadId: "howler/t1" }, verb, ...extra });
const frame = (e: unknown) => ({ type: "pack.activity", at: "t", event: e });
const kbRead = event("r1", "kb-read", { target: { kind: "kb-entry", id: "kb-d-abc1234", domain: "d", title: "Crawl" } });
const thread = event("t1", "thread-active", { actor: { kind: "wolf", wolf: "ranger", threadId: "ranger/t9", title: "Fix it" } });

async function mount(opts: { memory?: boolean } = {}) {
	let push: (f: unknown) => void = () => {};
	const hub = createEventHub({
		open: (a) => ({
			async *[Symbol.asyncIterator]() {
				const queue: unknown[] = [];
				let wake: (() => void) | undefined;
				push = (f) => { queue.push(f); wake?.(); };
				for (;;) {
					while (queue.length === 0) await new Promise<void>((r) => { wake = r; a.signal.addEventListener("abort", () => r(), { once: true }); });
					if (a.signal.aborted) return;
					yield queue.shift();
				}
			},
		}),
	});
	const reads = { status: [] as string[], plan: 0 };
	const client = {
		api: {
			activity: { presence: async () => ({ v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [] }) },
			memory: { status: async ({ path }: { path: { name: string } }) => { reads.status.push(path.name); return { pending: undefined }; } },
			kb: { curationPlan: async () => { reads.plan++; return { queued: 2 }; } },
		},
	};
	const calls: unknown[][] = [];
	const onMap = new Set(["ent:kb-d-abc1234"]);
	const host = {
		settings: { live: { enabled: true, memory: opts.memory ?? true }, privateView: false },
		wolves: ["howler", "ranger"],
		highlight: (h: unknown) => { calls.push(["highlight", h]); },
		flyTo: (ids: readonly string[]) => { calls.push(["flyTo", ids]); return true; },
		nodesOnMap: (ids: readonly string[]) => new Set(ids.filter((i) => onMap.has(i))),
	};
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () => root!.render(
		<QueryClientProvider client={createQueryClient({ queries: { retry: false, gcTime: 0 } })}><RuntimeContext.Provider value={{ hub, client } as never}>
			<EventHubProvider hub={hub}><ActivityPanel host={host} /></EventHubProvider>
		</RuntimeContext.Provider></QueryClientProvider>,
	));
	await act(async () => { await tick(); });
	return { push: async (e: unknown) => { await act(async () => { push(frame(e)); await tick(); }); }, calls, reads, hub };
}
const rows = () => [...document.querySelectorAll("[role=button], div.flex.items-center.gap-2.rounded-md")].map((el) => el.textContent ?? "");
const tabs = () => [...document.querySelectorAll("[role=tab]")].map((el) => el.textContent);

describe("activity panel", () => {
	it("shows a live line, rings its entry and flies to it when the line is clicked", async () => {
		const m = await mount();
		await m.push(kbRead);
		assert.match(rows().join("|"), /howler · read Crawl/);
		const row = [...document.querySelectorAll("[role=button]")].find((e) => /read Crawl/.test(e.textContent ?? ""))!;
		await act(async () => { (row as HTMLElement).click(); });
		assert.deepEqual(m.calls.find((c) => c[0] === "flyTo"), ["flyTo", ["ent:kb-d-abc1234"]]);
		const ring = m.calls.find((c) => c[0] === "highlight" && c[1])!;
		assert.deepEqual((ring[1] as { target: unknown }).target, { kind: "kb-entry", id: "kb-d-abc1234", domain: "d" });
		m.hub.close();
	});

	it("the KB tab keeps only lines about the KB, and the Memory tab is not offered while Memory is off", async () => {
		const m = await mount({ memory: false });
		assert.deepEqual(tabs(), ["All", "KB"]);
		await m.push(kbRead);
		await m.push(thread);
		assert.equal(rows().filter((t) => /read Crawl|started working/.test(t)).length, 2);
		await act(async () => { (document.querySelectorAll("[role=tab]")[1] as HTMLElement).click(); });
		const text = rows().join("|");
		assert.match(text, /read Crawl/);
		assert.doesNotMatch(text, /started working/);
		m.hub.close();
	});

	it("marks the selected tab with aria-selected and a class the other tabs do not have", async () => {
		const m = await mount();
		const all = () => [...document.querySelectorAll("[role=tab]")] as HTMLElement[];
		assert.deepEqual(all().map((t) => t.getAttribute("aria-selected")), ["true", "false", "false"]);
		assert.notEqual(all()[0]!.className, all()[1]!.className);
		assert.match(all()[0]!.className, /bg-muted /);
		assert.match(all()[1]!.className, /text-muted-foreground/);
		await act(async () => { all()[1]!.click(); });
		assert.deepEqual(all().map((t) => t.getAttribute("aria-selected")), ["false", "true", "false"]);
		m.hub.close();
	});

	it("the Memory tab reads the curator queue and each wolf status once, however many events arrive", async () => {
		const m = await mount();
		assert.deepEqual(tabs(), ["All", "KB", "Memory"]);
		await act(async () => { (document.querySelectorAll("[role=tab]")[2] as HTMLElement).click(); await tick(); });
		assert.deepEqual([...m.reads.status].sort(), ["howler", "ranger"]);
		assert.equal(m.reads.plan, 1);
		await m.push(event("o1", "memory-observe", { detail: { count: 8600, capacity: 40000 } }));
		await m.push(event("o2", "memory-observe", { detail: { count: 9000, capacity: 40000 } }));
		assert.match(document.body.textContent ?? "", /9k of 40k/);
		assert.equal(m.reads.status.length, 2);
		assert.equal(m.reads.plan, 1);
		m.hub.close();
	});

	it("a highlight pinned by a tap clears after 3 s, and one pinned by a mouse does not", async () => {
		const m = await mount();
		await m.push(kbRead);
		const row = [...document.querySelectorAll("[role=button]")].find((e) => /read Crawl/.test(e.textContent ?? ""))! as HTMLElement;
		const timers: Array<() => void> = [];
		const realSet = globalThis.setTimeout;
		(globalThis as { setTimeout: unknown }).setTimeout = (fn: () => void, ms?: number, ...rest: unknown[]) => {
			if (ms === 3000) { timers.push(fn); return 0 as never; }
			return (realSet as unknown as (...a: unknown[]) => never)(fn, ms, ...rest);
		};
		const press = (type: string) => {
			const e = new (window as never as { Event: typeof Event }).Event("pointerdown", { bubbles: true });
			(e as unknown as { pointerType: string }).pointerType = type;
			row.dispatchEvent(e);
		};
		const clears = () => m.calls.filter((c) => c[0] === "highlight" && c[1] === null).length;
		try {
			await act(async () => { press("touch"); row.click(); });
			assert.equal(timers.length, 1);
			const before = clears();
			await act(async () => { timers[0]!(); });
			assert.equal(clears(), before + 1);
			await act(async () => { press("mouse"); row.click(); });
			assert.equal(timers.length, 1);
		} finally {
			globalThis.setTimeout = realSet;
		}
		m.hub.close();
	});
});
