/** Seam: src/systems/thread/views (Transcript): user-role deliveries from sub-agents and other threads draw as collapsed cards (TH-01.25, TH-06). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: FakeResizeObserver, getComputedStyle: () => ({ getPropertyValue: () => "" }) });
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { Transcript } = await import("../../../src/systems/thread/views/Transcript.tsx");

const tick = () => new Promise((r) => setTimeout(r, 15));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
});

async function draw(text: string): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	const messages = [{ id: "m1", role: "user" as const, parts: [{ type: "text", id: "m1-t0", text }] }] as never;
	await act(async () => { root!.render(<Transcript messages={messages} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} />); await tick(); });
	return host;
}
const q = (h: HTMLElement, id: string) => h.querySelector(`[data-testid='${id}']`);

describe("delivery cards", () => {
	it("draws a sub-agent result collapsed to its summary and expands to the body", async () => {
		const host = await draw("Sub-agent \"scout\" completed after 7s.\n\nFound three leaks.\n\n[delivery d1]");
		assert.equal(q(host, "subagent-message")?.getAttribute("data-event"), "result");
		assert.equal(q(host, "subagent-message-status")?.textContent, "completed in 7s");
		assert.equal(q(host, "subagent-message-summary")?.textContent, "Found three leaks.");
		assert.equal(q(host, "subagent-message-body"), null);
		await act(async () => { (q(host, "subagent-message-toggle") as HTMLElement).click(); await tick(); });
		assert.equal(q(host, "subagent-message-body")?.textContent?.includes("Found three leaks."), true);
	});

	it("draws a thread-to-thread report with its direction and first line", async () => {
		const host = await draw("Report from work-wolfpack-AbCdEfG1: # Done\nAll shipped.\n\n[thread-message from=work-wolfpack-AbCdEfG1 to=home]");
		assert.equal(q(host, "thread-message")?.getAttribute("data-direction"), "to-home");
		assert.equal(q(host, "thread-message-summary")?.textContent, "Done");
	});

	it("leaves an owner's own text alone", async () => {
		const host = await draw("please fix it");
		assert.equal(q(host, "subagent-message"), null);
		assert.equal(q(host, "thread-message"), null);
	});
});
