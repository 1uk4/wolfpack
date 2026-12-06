/** Seam: the main thread's pane header: back, wolf mark, wolf name, working/idle; no Home, git row, compact row; right on first paint. */
import { dom, setWide } from "./helpers/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
const loc = { hash: "" };
const hist = { state: null as unknown, pushState() {}, replaceState() {} };
const localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.assign(globalThis, { ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
Object.assign(dom.window, { ResizeObserver: FakeResizeObserver, scrollY: 0, localStorage, location: loc, history: hist });

const { PaneHost } = await import("../src/shared/panes/pane-host.tsx");
const { RuntimeProvider } = await import("../src/shared/app/app.tsx");
const { createQueryClient } = await import("../src/shared/query/query-client.ts");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { V1ClientError } = await import("@wolfpack/client/browser");
const { PaneProvider } = await import("../src/shared/panes/pane-context.tsx");
const { ThreadPage } = await import("../src/systems/thread/views/index.ts");
type Api = Parameters<typeof ThreadPage>[0]["api"];
type Systems = Parameters<typeof PaneHost>[0]["systems"];


const tick = () => new Promise((r) => setTimeout(r, 20));
let loadDetail = false;
const homeThread = { id: "howler/home", wolf: "howler", kind: "home", title: "Home", busy: true, lastEventId: 3, settings: { tier: "main", autoShip: false }, messages: [], pendingCards: [] };
const api: Api = {
	snapshotFirst: false,
	listThreads: async () => [],
	getThread: (async () => (loadDetail ? homeThread : new Promise(() => {}))) as unknown as Api["getThread"],
	getThreadFocus: async () => ({ workspace: null, itemId: null }),
	submit: async () => ({ messageId: "m", disposition: "started" }) as never,
	abort: async () => {},
	answerCard: async () => ({}),
	skipCard: async () => ({}),
	compact: async () => ({}),
	getContext: async () => ({ tokens: 89300, window: 200000, compacting: false, compactions: { count: 0 } }),
	watchThread: (async function* (_id: string, o?: { onState?: (s: "live") => void }) { o?.onState?.("live"); await new Promise(() => {}); }) as Api["watchThread"],
} as Api;
const View = () => <ThreadPage api={api} id="howler/home" />;
const systems = [{ id: "thread", nav: [], routes: [{ id: "chat", path: "/chat", title: "Chat", view: View }] }] as unknown as Systems;
const runtime = { client: { api: {
	threads: { git: async () => ({ branch: "main", dirty: false, ahead: 0, behind: 0 }), cost: async () => { throw new V1ClientError("not_found", "none"); }, list: async () => ({ items: [{ id: "howler/home", wolf: "howler", kind: "home", title: "Home", status: "busy" }] }) },
	wolves: { list: async () => ({ items: [{ name: "howler", state: "online", color: "#ff8800" }] }) },
} } } as never;
const queries = createQueryClient({ queries: { retry: false, gcTime: 0 } });
let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { loc.hash = "#/chat"; setWide(true); });
afterEach(() => {
	queries.clear();
	if (root) act(() => root!.unmount());
	root = null;
	host?.remove();
});
async function mount(): Promise<void> {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<RuntimeProvider runtime={runtime}><QueryClientProvider client={queries}><PaneProvider systems={systems}><PaneHost systems={systems} /></PaneProvider></QueryClientProvider></RuntimeProvider>);
	});
	for (let i = 0; i < 5; i++) await act(async () => void (await tick()));
}
const header = () => host.querySelector("header")!;

describe("main thread header", () => {
	it("first load, before the transcript: back, one wolf shimmer, the wolf's name, Working; no Home, git, compact row", async () => {
		loadDetail = false;
		await mount();
		const h = header();
		assert.equal(h.querySelector("h1")?.textContent, "howler");
		assert.match(h.querySelector('[data-testid="thread-working"]')?.textContent ?? "", /Working/);
		assert.equal(h.querySelectorAll("[data-working], [data-testid=orchestrator-icon]").length, 1);
		assert.equal(h.querySelectorAll("[data-working]").length, 1);
		const order = Array.from(h.querySelectorAll("button[aria-label=Back], [data-working], [data-testid=orchestrator-icon], h1, [data-testid=thread-working]"));
		assert.deepEqual(order.map((n) => n.tagName === "BUTTON" ? "back" : n.tagName === "H1" ? "title" : n.getAttribute("data-testid") === "thread-working" ? "state" : "mark"), ["back", "mark", "title", "state"]);
		assert.doesNotMatch(host.textContent ?? "", /Home/);
		assert.equal(host.querySelector('[data-testid="thread-git"]'), null);
		assert.equal(host.querySelector('[data-testid="context-bar"]'), null);
	});

	it("loaded and idle: the same header, name from the id, no compact row", async () => {
		loadDetail = true;
		homeThread.busy = false;
		(runtime as any).client.api.threads.list = async () => ({ items: [{ id: "howler/home", wolf: "howler", kind: "home", title: "Home", status: "idle" }] });
		await mount();
		await act(async () => void (await tick()));
		assert.equal(header().querySelector("h1")?.textContent, "howler");
		assert.match(header().querySelector('[data-testid="thread-working"]')?.textContent ?? "", /Idle/);
		assert.equal(header().querySelectorAll("[data-working]").length, 0);
		assert.equal(host.querySelector('[data-testid="context-bar"]'), null);
		assert.doesNotMatch(host.textContent ?? "", /Home/);
	});
});
