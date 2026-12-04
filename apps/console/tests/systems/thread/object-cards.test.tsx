/** Seam: src/systems/thread/views (Transcript): object parts of an assistant message draw as cards (TH-08). */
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

async function draw(parts: unknown[]): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	const messages = [{ id: "m1", role: "assistant" as const, parts }] as never;
	await act(async () => { root!.render(<Transcript messages={messages} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} />); await tick(); });
	return host;
}

const obj = (objectType: string, rev: number, data: unknown) => ({ type: "object", id: "o1", objectId: "o1", objectType, rev, data });

describe("Transcript pinned-strip reserve", () => {
	it("pads the transcript top by the strip's measured height plus 8px, and 1rem with no strip", async () => {
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		const render = (topPad?: number) => <Transcript messages={[] as never} hasMore={false} loadingEarlier={false} earlierCount={0} loadEarlier={async () => 0} renderTool={() => null} topPad={topPad} />;
		await act(async () => { root!.render(render(40)); await tick(); });
		assert.match(host.querySelector("[data-testid='transcript-column']")?.getAttribute("style") ?? "", /--pin-pt:\s*48px/);
		await act(async () => { root!.render(render(0)); await tick(); });
		assert.match(host.querySelector("[data-testid='transcript-column']")?.getAttribute("style") ?? "", /--pin-pt:\s*1rem/);
	});
});

describe("Transcript object cards", () => {
	it("draws a decision with its chosen option, rationale and an updated marker", async () => {
		const host = await draw([obj("decision", 3, { title: "Pick a db", options: [{ id: "a", label: "Postgres" }, { id: "b", label: "SQLite" }], chosen: "a", rationale: "Scales." })]);
		const opts = Array.from(host.querySelectorAll("[data-testid='decision-option']")) as HTMLElement[];
		assert.deepEqual(opts.map((o) => [o.dataset.chosen, o.textContent]), [["true", "PostgresChosen"], ["false", "SQLite"]]);
		assert.equal(host.querySelector("[data-testid='decision-rationale']")?.textContent, "Scales.");
		assert.equal(host.querySelector("[data-testid='object-updated']")?.textContent, "updated 2 times");
	});

	it("draws a plan graph with a done count; a work-item node opens the item, a free-form step does nothing", async () => {
		const WORK = "work-wolfpack-ASNQgEf";
		const node = (id: string, status: string) => ({ id, label: `step ${id}`, kind: "step", status });
		const host = await draw([obj("graph", 1, { nodes: [node(WORK, "done"), node("b", "todo")], edges: [{ from: "b", to: WORK }] })]);
		assert.equal(host.querySelector("[data-testid='graph-progress']")?.textContent, "1/2 done");
		const hit = (id: string) => host.querySelector(`[data-node-id="${id}"] [data-testid="graph-node-hit"]`) as HTMLElement;
		Object.defineProperty(window, "location", { configurable: true, value: { hash: "" } });
		await act(async () => void hit("b").click());
		assert.equal(window.location.hash, "");
		await act(async () => void hit(WORK).click());
		assert.equal(window.location.hash, `#/work?id=${WORK}`);
	});

	it("draws a checklist with done/total progress, skipped items leaving the total", async () => {
		const host = await draw([obj("checklist", 1, { title: "Ship", items: [{ id: "1", label: "a", state: "done" }, { id: "2", label: "b", state: "todo" }, { id: "3", label: "c", state: "skipped" }] })]);
		assert.equal(host.querySelector("[data-testid='checklist-progress-text']")?.textContent, "1/2 done · 1 skipped");
		assert.equal(host.querySelectorAll("[data-testid='checklist-item']").length, 3);
		assert.equal(host.querySelector("[data-testid='object-updated']"), null);
	});
});
