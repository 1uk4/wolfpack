/** Seam: src/systems/thread/views/ask/confidence-rail (ConfidenceRail): a static, aria-hidden fill-to-value rail tinted from the --confidence-* ramp. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { ConfidenceRail } = await import("../../../src/systems/thread/views/ask/confidence-rail.tsx");

let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

const show = (value: number): HTMLElement => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root!.render(<ConfidenceRail value={value} />));
	return host;
};
const fill = (host: HTMLElement): HTMLElement => host.querySelector<HTMLElement>('[data-testid="confidence-fill"]')!;

describe("ConfidenceRail", () => {
	it("fills to the value percent, empty at 0 and full at 100", () => {
		assert.equal(fill(show(70)).style.width, "70%");
		act(() => root!.unmount());
		assert.equal(fill(show(0)).style.width, "0%");
		act(() => root!.unmount());
		assert.equal(fill(show(100)).style.width, "100%");
	});
	it("colours each stop from its own token and a non-stop like 50", () => {
		const colour = (v: number): string => {
			const c = fill(show(v)).style.backgroundColor;
			act(() => root!.unmount());
			return c;
		};
		assert.deepEqual([30, 50, 70, 90].map(colour), ["var(--confidence-30)", "var(--confidence-50)", "var(--confidence-70)", "var(--confidence-90)"]);
		assert.equal(colour(55), "var(--confidence-50)");
	});
	it("draws ticks at 30, 50, 70 and 90 only, is aria-hidden and uses no hex colour", () => {
		const host = show(60);
		const ticks = Array.from(host.querySelectorAll<HTMLElement>("[data-tick]")).map((t) => t.style.left);
		assert.deepEqual(ticks, ["30%", "50%", "70%", "90%"]);
		assert.equal(host.querySelector('[data-testid="confidence-rail"]')!.getAttribute("aria-hidden"), "true");
		assert.doesNotMatch(host.innerHTML, /#[0-9a-fA-F]{3,8}\b/);
	});
});
