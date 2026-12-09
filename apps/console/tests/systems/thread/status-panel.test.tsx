/** Seam: systems/thread StatusPanel: collapsed summary by default, expands on tap, and unpin removes a pin. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
const mem = new Map<string, string>();
(globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };

const { StatusPanel } = await import("../../../src/systems/thread/views/StatusPanel.tsx");
const store = await import("../../../src/systems/thread/model/pin-store.ts");

let root: Root | null = null;
beforeEach(() => { mem.clear(); store.resetPinStore(); });
afterEach(() => { if (root) act(() => root!.unmount()); root = null; document.body.innerHTML = ""; });

describe("StatusPanel", () => {
	it("is collapsed by default, expands on tap and unpins a pin", async () => {
		store.pin("t", { kind: "kb", id: "e1", title: "Lamp notes", pinnedBy: "owner" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => { root!.render(<StatusPanel threadId="t" context={null} feature={null} objects={[]} />); });
		assert.equal(host.querySelector('[data-testid="status-panel-body"]'), null);
		await act(async () => { (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click(); });
		assert.equal(host.querySelectorAll('[data-testid="status-pin"]').length, 1);
		await act(async () => { (host.querySelector('[aria-label="Unpin Lamp notes"]') as HTMLElement).click(); });
		assert.equal(host.querySelectorAll('[data-testid="status-pin"]').length, 0);
	});
});

describe("StatusPanel frame pins", () => {
	it("lists a frame pin with a frame icon and opens it through onOpenView as kind frame", async () => {
		store.pin("t", { kind: "frame", id: "plan.html", title: "Plan", pinnedBy: "owner" });
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		const opened: string[] = [];
		await act(async () => { root!.render(<StatusPanel threadId="t" context={null} feature={null} objects={[]} onOpenView={(k, i) => void opened.push(`${k}:${i}`)} />); });
		await act(async () => { (host.querySelector('[data-testid="status-panel-toggle"]') as HTMLElement).click(); });
		assert.equal(host.querySelectorAll('[data-testid="status-pin-frame"]').length, 1);
		await act(async () => { (host.querySelector('[data-testid="status-pin"] button') as HTMLElement).click(); });
		assert.deepEqual(opened, ["frame:plan.html"]);
	});
});
