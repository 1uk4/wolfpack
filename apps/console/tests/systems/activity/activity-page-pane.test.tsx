/** The Activity page in the second pane of a two-pane hash reads its own pane's query, not the focused pane's or the raw hash. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const win = dom.window as unknown as Record<string, unknown>;
const mem = new Map<string, string>();
win.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
win.location = { hash: "#/~p=%2Fthreads%3Fverb%3Dwrong~%2Factivity%3Fverb%3Dshipped&r=0.5&o=0" };
win.history = { state: null, pushState() {}, replaceState() {} };
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

const { ActivityPage } = await import("../../../src/systems/activity/views/ActivityPage.tsx");
const { RuntimeContext } = await import("../../../src/shared/app/app.tsx");
const { PaneProvider, PaneScope } = await import("../../../src/shared/panes/pane-context.tsx");

let root: Root | null = null;
afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

describe("activity page in a pane", () => {
	it("loads with the filters of its own (second) pane's route", async () => {
		const seen: Record<string, string>[] = [];
		const history = async (a: { query: Record<string, string> }) => { seen.push(a.query); return { rows: [] }; };
		const rt = { client: { api: { activity: { history } } } };
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(
			<RuntimeContext.Provider value={rt as never}>
				<PaneProvider systems={[]}><PaneScope index={1}><ActivityPage /></PaneScope></PaneProvider>
			</RuntimeContext.Provider>,
		));
		await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
		assert.equal(seen[0]?.verb, "shipped");
	});
});
