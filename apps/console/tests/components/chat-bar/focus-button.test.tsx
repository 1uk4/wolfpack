import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

(globalThis as Record<string, unknown>).self ??= globalThis;
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	CustomEvent: dom.window.CustomEvent,
	Event: dom.window.Event,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
	ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
	getComputedStyle: () => ({ animationName: "none" }),
});
Object.assign(dom.window.Element.prototype, { attachEvent() {}, detachEvent() {} });

const { FakeNav, currentUrl } = await import("../../helpers/fake-nav.tsx");
const { FocusThreadButton } = await import("../../../components/chat-bar/focus-button.tsx");
const { FOCUS_THREAD_EVENT } = await import("../../../src/core/graph/live/focus-thread.ts");

const host = document.createElement("div");
document.body.appendChild(host);
let root: Root | null = null;
const mount = async (start: string, target: { wolf: string; threadId: string } | null) => {
	root = createRoot(host);
	await act(async () => root!.render(<FakeNav start={start}><FocusThreadButton target={target} /></FakeNav>));
	return host.querySelector('[data-testid="focus-thread"]') as HTMLButtonElement;
};
afterEach(async () => {
	await act(async () => root?.unmount());
	root = null;
});
after(() => host.remove());

describe("the chat bar's Focus thread button", () => {
	it("on the graph it asks the camera to fly to this thread, without leaving the page", async () => {
		const seen: unknown[] = [];
		const on = (e: Event) => seen.push((e as CustomEvent).detail);
		window.addEventListener(FOCUS_THREAD_EVENT, on);
		const btn = await mount("/graph", { wolf: "howler", threadId: "howler/feat-a" });
		assert.equal(btn.getAttribute("aria-label"), "Focus thread");
		await act(async () => btn.click());
		window.removeEventListener(FOCUS_THREAD_EVENT, on);
		assert.deepEqual(seen, [{ wolf: "howler", threadId: "howler/feat-a" }]);
		assert.equal(currentUrl(), "/graph");
	});

	it("off the graph it opens /graph with the thread to focus", async () => {
		const btn = await mount("/wolf/howler/thread/feat-a", { wolf: "howler", threadId: "howler/feat-a" });
		await act(async () => btn.click());
		assert.equal(currentUrl(), "/graph?focusThread=howler%2Fhowler%2Ffeat-a");
	});

	it("is disabled when there is no thread", async () => {
		const btn = await mount("/graph", null);
		assert.equal(btn.disabled, true);
	});
});
