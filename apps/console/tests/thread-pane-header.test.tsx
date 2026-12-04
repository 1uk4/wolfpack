/** Seam: ThreadPage inside a pane fills the standard header: status (wolf, model, working/idle), the pinned strip as the second row on desktop, and in the body on a phone. */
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
const { PaneProvider } = await import("../src/shared/panes/pane-context.tsx");
const { ThreadPage } = await import("../src/systems/thread/views/index.ts");
type Api = Parameters<typeof ThreadPage>[0]["api"];
type Systems = Parameters<typeof PaneHost>[0]["systems"];

const tick = () => new Promise((r) => setTimeout(r, 20));
const thread = { id: "howler/f1", wolf: "howler", kind: "feature", title: "Fix the lamp", busy: false, lastEventId: 3, boundItem: "work-wolfpack-AbC1234", settings: { tier: "main", autoShip: false }, messages: [], pendingCards: [] };
const api: Api = {
	snapshotFirst: false,
	listThreads: async () => [],
	getThread: (async () => thread) as unknown as Api["getThread"],
	getThreadFocus: async () => ({ workspace: null, itemId: null }),
	submit: async () => ({ messageId: "m", disposition: "started" }) as never,
	abort: async () => {},
	answerCard: async () => ({}),
	skipCard: async () => ({}),
	watchThread: (async function* (_id: string, o?: { onState?: (s: "live") => void }) { o?.onState?.("live"); await new Promise(() => {}); }) as Api["watchThread"],
};
const View = () => <ThreadPage api={api} id="howler/f1" />;
const systems = [{ id: "thread", nav: [], routes: [{ id: "chat", path: "/chat", title: "Chat", view: View }] }] as unknown as Systems;

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { loc.hash = "#/chat"; setWide(true); });
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	host?.remove();
});
async function mount(): Promise<void> {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<PaneProvider systems={systems}><PaneHost systems={systems} /></PaneProvider>);
		await tick();
		await tick();
	});
}
const slot = (name: string) => host.querySelector(`[data-slot="${name}"]`);

describe("thread in a pane header", () => {
	it("desktop: status shows wolf, model and idle; the pinned strip is the second row; the title is the thread's", async () => {
		await mount();
		assert.equal(host.querySelector("h1")?.textContent, "Fix the lamp");
		assert.match(slot("status")?.textContent ?? "", /howler.*main.*idle/);
		assert.ok(slot("second-row")?.querySelector('[data-testid="pinned-strip"]'));
		assert.equal(host.querySelectorAll('[data-testid="pinned-strip"]').length, 1);
	});

	it("phone: the header has no second row, so the pinned strip stays in the page body", async () => {
		setWide(false);
		await mount();
		assert.equal(slot("second-row"), null);
		assert.ok(host.querySelector('[data-testid="thread-page"] [data-testid="pinned-strip"]'));
	});
});
