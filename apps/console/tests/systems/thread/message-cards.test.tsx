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

const { ThreadProviders } = await import("../../helpers/thread-providers.tsx");
const WF = "work-wolfpack-AbCdEfG1";
const workApi = {
	work: { getRecord: async () => ({ id: WF, title: "Lamp rewiring", kind: "feature", stage: "doing", plan: "", record: "" }) },
	threads: { list: async () => ({ items: [{ id: "howler/f9", wolf: "howler", kind: "feature", title: "t", boundWorkItem: WF }] }) },
};

async function draw(text: string, api?: Record<string, unknown>): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	const messages = [{ id: "m1", role: "user" as const, parts: [{ type: "text", id: "m1-t0", text }] }] as never;
	await act(async () => { root!.render(<ThreadProviders api={api}><Transcript messages={messages} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} /></ThreadProviders>); await tick(); await tick(); await tick(); await tick(); });
	return host;
}
const q = (h: HTMLElement, id: string) => h.querySelector(`[data-testid='${id}']`);

describe("transcript column", () => {
	it("fills the pane width with gutters and no max-width, for the thread page and the subagent modal alike", async () => {
		for (const messageClass of [undefined, () => "pl-2"]) {
			const host = document.createElement("div");
			document.body.appendChild(host);
			root = createRoot(host);
			await act(async () => { root!.render(<ThreadProviders><Transcript messages={[] as never} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} messageClass={messageClass} /></ThreadProviders>); await tick(); });
			const col = q(host, "transcript-column")!.className;
			assert.doesNotMatch(col, /max-w-/);
			assert.match(col, /\bw-full\b/);
			assert.match(col, /\bpx-4\b/);
			assert.match(col, /\bmd:px-6\b/);
			// Room under the last message: it sits a little above the bottom edge, docked bar or floating.
			assert.match(col, /\bpb-10\b/);
			act(() => root!.unmount());
			root = null;
		}
	});
});

describe("owner messages", () => {
	it("renders the owner's message as the old full-width block headed You, not a right-aligned bubble", async () => {
		const host = await draw("Testing\nsecond line");
		const block = q(host, "user-message") as HTMLElement;
		assert.ok(block);
		assert.match(block.className, /\bw-full\b/);
		assert.match(block.className, /\bborder-l-\[calc\(3ch-14px\)\]/);
		assert.match(block.className, /\bbg-card\b/);
		assert.equal(block.firstElementChild?.textContent, "You");
		assert.equal(q(host, "user-message-text")?.textContent, "Testing\nsecond line");
		assert.match(q(host, "user-message-text")!.className, /\bwhitespace-pre-wrap\b/);
		assert.equal(host.querySelector(".group-\\[\\.is-user\\]\\:ml-auto"), null);
	});

	it("takes another speaker's label and colours when the transcript names one (the subagent modal's parent brief)", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		const messages = [{ id: "m1", role: "user" as const, parts: [{ type: "text", id: "m1-t0", text: "check the wiring" }] }] as never;
		await act(async () => { root!.render(<ThreadProviders><Transcript messages={messages} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} userBlock={() => ({ label: "Parent", className: "border-l-thread-accent bg-thread-accent/10" })} /></ThreadProviders>); await tick(); await tick(); });
		const block = q(host, "user-message") as HTMLElement;
		assert.equal(block.firstElementChild?.textContent, "Parent");
		assert.match(block.className, /\bborder-l-thread-accent\b/);
		assert.match(block.className, /\bbg-thread-accent\/10\b/);
		assert.doesNotMatch(block.className, /\bbg-card\b/);
	});
});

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

	it("a feature report names its feature and links to the feature thread", async () => {
		const host = await draw(`Report from ${WF}: # Done\nAll shipped.\n\n[thread-message from=${WF} to=home]`, workApi);
		for (let i = 0; i < 40 && !q(host, "thread-message-open"); i++) await act(async () => { await tick(); });
		assert.match(q(host, "thread-message-title")?.textContent ?? host.innerHTML, /Feature thread Lamp rewiring/);
		assert.equal(q(host, "thread-message-open")?.getAttribute("href"), "#/threads?id=howler%2Ff9");
	});

	it("leaves an owner's own text alone", async () => {
		const host = await draw("please fix it");
		assert.equal(q(host, "subagent-message"), null);
		assert.equal(q(host, "thread-message"), null);
	});
});
