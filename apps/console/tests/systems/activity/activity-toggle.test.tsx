/** The toolbar's Activity button: the unseen badge counts lines that arrived while the panel was closed, and clicking opens the panel and clears it. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const data: Record<string, string> = { "wolfpack.graph.activityFeed.open": "0", "wolfpack.graph.activity.seenUpTo": "100" };
Object.assign(globalThis, {
	window: Object.assign(dom.window, { innerWidth: 1200, location: { hash: "" } }),
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	localStorage: { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v; } },
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { ActivityToggle } = await import("../../../src/systems/activity/views/ActivityToggle.tsx");
const { panelStore } = await import("../../../src/systems/activity/api/index.ts");

let root: Root | null = null;
afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

describe("activity toggle", () => {
	it("shows the count of lines newer than the seen mark while closed, caps it at 99+, and opening clears it", async () => {
		const host = { settings: { live: { enabled: true, memory: true }, privateView: false } };
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityToggle host={host as never} />));
		const button = () => document.querySelector("button")!;
		assert.equal(button().getAttribute("aria-label"), "Activity");
		await act(async () => panelStore().sync([90, 110, 120]));
		assert.equal(button().getAttribute("aria-label"), "Activity, 2 new");
		assert.match(button().textContent ?? "", /^2$/);
		await act(async () => panelStore().sync(Array.from({ length: 120 }, (_, i) => 200 + i)));
		assert.match(button().textContent ?? "", /^99\+$/);
		await act(async () => { button().click(); });
		assert.equal(button().getAttribute("aria-label"), "Activity");
		assert.equal(button().getAttribute("aria-pressed"), "true");
		assert.equal(button().textContent, "");
	});
});
