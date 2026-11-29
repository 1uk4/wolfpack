import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

(globalThis as Record<string, unknown>).self ??= globalThis;
const dom = parseHTML("<!doctype html><html><body></body></html>");
const mem = new Map<string, string>();
const localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
Object.assign(globalThis, {
	window: Object.assign(dom.window, { localStorage }),
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	KeyboardEvent: dom.window.KeyboardEvent,
	Event: dom.window.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	getComputedStyle: () => ({ animationName: "none" }),
});
Object.assign(dom.window.Element.prototype, { attachEvent() {}, detachEvent() {} });

// linkedom does not track focus: record it so document.activeElement answers like a browser.
let focused: Element | null = null;
(dom.window.HTMLElement.prototype as any).focus = function () { focused = this; };
Object.defineProperty(dom.document, "activeElement", { get: () => focused, configurable: true });

// matchMedia stub: `phone` decides the shared PHONE_QUERY (answered through isPhoneViewport, the same rule); flipping it notifies listeners like a real resize.
let phone = true;
const mqls = new Set<() => void>();
(window as any).matchMedia = (query: string) => ({
	get matches() { return query === PHONE_QUERY ? isPhoneViewport(phone ? 390 : 1280, 800, false) : false; },
	addEventListener: (_: string, cb: () => void) => void mqls.add(cb),
	removeEventListener: (_: string, cb: () => void) => void mqls.delete(cb),
});
const resize = (toPhone: boolean) => act(async () => { phone = toPhone; mqls.forEach((cb) => cb()); });

const { PHONE_QUERY, isPhoneViewport } = await import("../../../src/core/thread/phone-viewport.ts");
const { ServerEventsProvider } = await import("../../../components/shell/server-events.tsx");
const { FakeNav } = await import("../../helpers/fake-nav.tsx");
const { AttachedThreadProvider } = await import("../../../components/chat-bar/attached-thread.tsx");
const { ChatBar } = await import("../../../components/chat-bar/chat-bar.tsx");
const { ATTACHED_KEY, BAR_EXTRAS } = await import("../../../src/core/thread/chat-bar.ts");
const { dataStore } = await import("../../../src/core/data-store.ts");
// The extras (cards, peek, badge, switcher) are off in the shipped floating chat; this file covers their kept code, so it switches them on.
Object.assign(BAR_EXTRAS, { cards: true, peek: true, badge: true, switcher: true });

type Call = { url: string; body?: any };
let calls: Call[] = [];
/** Per thread slug: what GET thread returns. */
let bodies: Record<string, { messages: any[]; pendingCards: any[] }> = {};
let threadStatus: Record<string, string> = {};
let extraThreads: any[] = [];
let failGet = new Set<string>();
let needsYou: { wolf: string; threadId: string; raisedAt: string }[] | null = null; // null = the route fails
const handlers = new Map<string, (d: string) => void>();
const fakeSource = () => ({ close() {}, onOpen() {}, onEvent: (n: string, cb: (d: string) => void) => void handlers.set(n, cb) });
const emit = (n: string, d: object) => act(async () => void handlers.get(n)?.(JSON.stringify(d)));
const realFetch = globalThis.fetch;
const th = (id: string, extra: object = {}) => ({ id, title: id, kind: "feature", status: threadStatus[id] ?? "idle", ...extra });
const body = (slug: string) => bodies[slug] ?? { messages: [], pendingCards: [] };
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = String(input);
	if (init?.method === "POST") {
		calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
		const slug = /\/threads\/([^/]+)\//.exec(url)![1]!;
		if (url.endsWith("/submit")) body(slug).pendingCards = []; // the wolf closes every pending card as superseded
		const m = /\/cards\/([^/]+)\//.exec(url);
		if (m) body(slug).pendingCards = body(slug).pendingCards.filter((p) => p.callId !== m[1]);
		return new Response(JSON.stringify({ disposition: "started" }), { status: 200 });
	}
	if (url === "/api/needs-you") return needsYou ? Response.json({ items: needsYou }) : new Response("{}", { status: 500 });
	if (url === "/api/wolves") return Response.json({ wolves: [{ name: "w", ...(wolfColor ? { color: wolfColor } : {}) }, ...otherWolves.map((name) => ({ name }))] });
	if (url === "/api/wolves/w/threads") return Response.json({ threads: [...(noHome ? [] : [th("w/home", { kind: "home" })]), th("w/a"), th("w/b"), th("w/c"), ...extraThreads] });
	const g = /^\/api\/wolves\/w\/threads\/([^/?]+)\?/.exec(url);
	if (g) {
		const slug = g[1]!;
		if (failGet.has(slug)) return new Response("{}", { status: 500 });
		const snapshot = JSON.parse(JSON.stringify(body(slug)));
		return Response.json(snapshot);
	}
	return new Response("{}", { status: 503 });
}) as typeof fetch;

let root: Root | null = null;
/** Let stubbed fetches, promise chains and React effects settle (a few macrotask turns; no wall-clock sleeps). */
const flush = () => act(async () => void (await Promise.all([1, 2, 3, 4, 5, 6].map(() => new Promise((r) => setImmediate(r))))));
const until = async (cond: () => unknown, what: string) => {
	for (let i = 0; i < 100; i++) {
		if (cond()) return;
		await flush();
	}
	assert.fail(`timed out waiting for ${what}`);
};
const q = (s: string) => document.querySelector(s) as HTMLElement | null;
const qa = (s: string) => Array.from(document.querySelectorAll(s)) as HTMLElement[];
let startPath = "/kb";
let wolfColor: string | undefined; // the roster's colour for wolf "w"
let otherWolves: string[] = []; // more wolves on the roster (their den avatars)
let noHome = false; // the wolf has no home thread: nothing to auto-attach
async function mount(stored: object | null = A, extra?: React.ReactNode, expectBar = true) {
	if (stored) mem.set(ATTACHED_KEY, JSON.stringify(stored));
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<FakeNav start={startPath}>
				<ServerEventsProvider connect={fakeSource}>
					<AttachedThreadProvider>
						<ChatBar />
						{extra}
					</AttachedThreadProvider>
				</ServerEventsProvider>
			</FakeNav>,
		);
	});
	if (expectBar) await until(() => q('[data-testid="composer"] textarea'), "the composer");
	await flush();
}
const ta = () => q('[data-testid="composer"] textarea') as HTMLTextAreaElement;
const props = (el: HTMLElement, name: string) => (el as any)[Object.keys(el).find((k) => k.startsWith("__reactProps$"))!][name];
const type = (v: string) =>
	act(async () => {
		const el = ta();
		el.value = v;
		props(el, "onChange")({ target: el, currentTarget: el });
	});
const openFull = async () => {
	await click(q('[data-testid="chat-bar-settings"]'));
	await click(q('[data-testid="bar-sheet-open"]'));
};
const click = (el: HTMLElement | null) => act(async () => void props(el!, "onClick")({ currentTarget: el, target: el, preventDefault() {}, stopPropagation() {} }));
const submit = () => act(async () => void ta().closest("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
const byText = (sel: string, t: string) => qa(sel).find((b) => b.textContent?.trim() === t) ?? null;
const bar = () => q('[data-testid="chat-bar"]')!;
const touch = (el: HTMLElement, name: "onTouchStart" | "onTouchEnd" | "onTouchCancel", y: number, x = 0) =>
	act(async () => void props(el, name)({ touches: [{ clientX: x, clientY: y }], changedTouches: [{ clientX: x, clientY: y }] }));
const esc = () =>
	act(async () => {
		const ev = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(ev, { key: "Escape" });
		document.dispatchEvent(ev);
	});
const reserve = () => document.documentElement.style.getPropertyValue("--chat-bar-reserve");

afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
	threadStatus = {};
	dataStore.clear(); // the thread list goes through the client store: the next test must not read this one's list (production keeps one store per session)
	document.body.innerHTML = "";
	mem.clear();
	calls = [];
	bodies = {};
	handlers.clear();
	phone = true;
	startPath = "/kb";
	noHome = false;
	wolfColor = undefined;
	otherWolves = [];
	document.body.style.overflow = "";
	document.documentElement.style.removeProperty("--chat-bar-reserve");
	delete (window as any).visualViewport;
	focused = null;
});
after(() => void (globalThis.fetch = realFetch));

const A = { wolf: "w", slug: "a", threadId: "w/a" };
const { setDockSlot } = await import("../../../components/chat-bar/dock-slot.ts");
const DockSlot = () => <div ref={setDockSlot} data-testid="thread-dock-slot" />;
/** Every class on the page that applies a box shadow (shadow-none removes one, so it is allowed). */
const shadows = () =>
	qa("*").flatMap((el) => (el.getAttribute("class") ?? "").split(/\s+/).filter((c) => /(^|:)shadow(-|$)/.test(c) && !/(^|:)shadow-none$/.test(c)));

describe("chat has no drop shadow", () => {
	it("draws none on the desktop floating bar", async () => {
		phone = false;
		await mount();
		assert.deepEqual(shadows(), []);
	});

	it("draws none on the phone bar", async () => {
		await mount();
		assert.deepEqual(shadows(), []);
	});

	it("draws none on the docked bar", async () => {
		startPath = "/wolf/w/thread/a";
		phone = false;
		await mount(A, <DockSlot />, false);
		await until(() => q('[data-testid="thread-dock-slot"] textarea'), "the docked composer");
		assert.deepEqual(shadows(), []);
	});
});

/** Gradient, fade or backdrop layers by class or test id (the bar's own inline wolf tint is not a layer behind it). */
const layers = () =>
	qa("*").flatMap((el) => [
		...(el.getAttribute("class") ?? "").split(/\s+/).filter((c) => /(^|:)(bg-gradient-|bg-linear-|from-|via-|to-)/.test(c)),
		...(/backdrop|scrim|fade/.test(el.getAttribute("data-testid") ?? "") ? [el.getAttribute("data-testid")!] : []),
	]);

describe("chat has no gradient or backdrop layer behind it", () => {
	for (const [name, path, isPhone] of [["the graph page", "/graph", false], ["a thread page on desktop", "/wolf/w/thread/b", false], ["a thread page on the phone", "/wolf/w/thread/b", true]] as const) {
		it(`draws none floating over ${name}`, async () => {
			startPath = path;
			phone = isPhone;
			await mount();
			assert.deepEqual(layers(), []);
		});
	}
});
