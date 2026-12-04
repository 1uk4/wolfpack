/** Seam: systems/thread PinnedStrip (TH-21.1, 21.3, 21.4): the store-driven chips, inline expansion, the phone sheet and the task chip. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
let wide = true;
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: wide, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const mem = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };

const { PinnedStrip } = await import("../../../src/systems/thread/views/PinnedStrip.tsx");
const store = await import("../../../src/systems/thread/model/pin-store.ts");

let root: Root | null = null;
beforeEach(() => { mem.clear(); store.resetPinStore(); wide = true; });
afterEach(() => { if (root) act(() => root!.unmount()); root = null; document.body.innerHTML = ""; });

const checklist = { objectId: "c1", rev: 1, pinRev: 0, type: "checklist" as const, data: { title: "Lamp steps", items: [{ id: "a", label: "Wire it", state: "done" }, { id: "b", label: "Test it", state: "todo" }] } } as never;
async function show(el: React.ReactElement): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => { root!.render(el); });
	return host;
}
const chips = (h: HTMLElement) => Array.from(h.querySelectorAll("[data-testid='pin-chip']")) as HTMLElement[];
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click(); });

describe("PinnedStrip", () => {
	it("draws a chip per stored pin, expands one inline at a time and keeps the expansion in the store", async () => {
		store.syncObjectPins("t", [{ type: "checklist", id: "c1", rev: 1 }]);
		store.pinView("t", { kind: "work", id: "work-wolfpack-abc1234", title: "The lamp task" });
		const host = await show(<PinnedStrip threadId="t" objects={[checklist]} />);
		assert.deepEqual(chips(host).map((c) => c.textContent?.replace(/\s+/g, " ").trim()), ["Lamp steps 1/2", "The lamp task"]);
		await click(chips(host)[0]!.querySelector("button"));
		assert.match(host.querySelector("[data-testid='pinned-expanded']")?.textContent ?? "", /Wire it/);
		assert.equal(store.getExpanded("t"), "checklist:c1");
	});

	it("unpins with the x, and the dismissal persists", async () => {
		store.syncObjectPins("t", [{ type: "checklist", id: "c1", rev: 1 }]);
		const host = await show(<PinnedStrip threadId="t" objects={[checklist]} />);
		await click(host.querySelector("[aria-label^='Hide']"));
		assert.equal(chips(host).length, 0);
		store.resetPinStore();
		store.syncObjectPins("t", [{ type: "checklist", id: "c1", rev: 1 }]);
		assert.equal(store.listPins("t").length, 0);
	});

	it("shows an expanded chip as a bottom sheet on a phone", async () => {
		wide = false;
		store.syncObjectPins("t", [{ type: "checklist", id: "c1", rev: 1 }]);
		store.setExpanded("t", { kind: "checklist", id: "c1" });
		const host = await show(<PinnedStrip threadId="t" objects={[checklist]} />);
		assert.match(host.querySelector("[data-testid='pinned-sheet']")?.textContent ?? "", /Wire it/);
		assert.equal(host.querySelector("[data-testid='pinned-expanded']"), null);
	});

	it("expands the task chip inline when the task model is ready, and opens the item when it is not", async () => {
		store.pin("t", { kind: "task", id: "task", title: "work-wolfpack-abc1234", pinnedBy: "agent" });
		const opened: string[] = [];
		const host = await show(<PinnedStrip threadId="t" objects={[]} taskLabel="Lamp feature · 1/3 done" taskPanel={<p data-testid="panel">graph</p>} onOpenWork={(id: string) => opened.push(id)} />);
		await click(chips(host)[0]!.querySelector("button"));
		assert.equal(host.querySelector("[data-testid='panel']")?.textContent, "graph");
		assert.equal(opened.length, 0);
		act(() => root!.unmount());
		const host2 = await show(<PinnedStrip threadId="t" objects={[]} onOpenWork={(id: string) => opened.push(id)} />);
		await click(chips(host2)[0]!.querySelector("button"));
		assert.deepEqual(opened, ["work-wolfpack-abc1234"]);
	});
});
