/** The Activity page: rows link to their graph node, the sentinel coming into view hands over the cursor, and the graph focus link matches the graph manifest. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

const { ActivityHistoryView } = await import("../../../src/systems/activity/views/ActivityHistoryView.tsx");
const { default: graph } = await import("../../../src/systems/graph/index.ts");
const { default: activity } = await import("../../../src/systems/activity/index.ts");

/** The test DOM has no IntersectionObserver: a stand-in whose live observers fire when the test scrolls the sentinel into view. */
const observers = new Set<(entries: { isIntersecting: boolean }[]) => void>();
(globalThis as Record<string, unknown>).IntersectionObserver = class {
	cb: (entries: { isIntersecting: boolean }[]) => void;
	constructor(cb: (entries: { isIntersecting: boolean }[]) => void) { this.cb = cb; }
	observe() { observers.add(this.cb); }
	disconnect() { observers.delete(this.cb); }
};
const scrollToEnd = async () => { await act(async () => { for (const cb of [...observers]) cb([{ isIntersecting: true }]); await new Promise((r) => setTimeout(r, 10)); }); };

let root: Root | null = null;
afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

const rows = [
	{ id: "1", source: "activity", ts: Date.now() - 12_000, verb: "shipped", actor: { kind: "wolf", wolf: "howler" }, target: { kind: "work-item", id: "Ab12", title: "Ship it" } },
	{ id: "2", source: "activity", ts: Date.now() - 60_000, verb: "kb-read", actor: { kind: "wolf", wolf: "ranger" }, target: { kind: "kb-section", id: "s1" } },
] as never;

async function mount(props: Record<string, unknown>) {
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () => root!.render(<ActivityHistoryView status="ready" rows={rows} graphHref={graph.links.focus} onMore={() => {}} onRetry={() => {}} {...props} />));
}

describe("activity page", () => {
	it("links a row to its graph node only where the map has one, and Load more hands over the cursor", async () => {
		const more: string[] = [];
		await mount({ nextCursor: "c2", onMore: (c: string) => more.push(c) });
		const rowEls = [...document.querySelectorAll("[data-testid=activity-row]")];
		assert.equal(rowEls[0]!.querySelector("a")?.getAttribute("href"), "#/kb?focus=work%3AAb12");
		assert.equal(rowEls[1]!.querySelector("a"), null);
		await scrollToEnd();
		assert.deepEqual(more, ["c2"]);
		assert.equal(document.querySelector("[data-testid=activity-more]"), null);
	});
	it("docked beside the graph, a row's node link focuses the node through the panel instead of navigating", async () => {
		const focused: string[] = [];
		await mount({ onFocusNode: (id: string) => focused.push(id) });
		const link = document.querySelector("[data-testid=activity-row] a") as HTMLElement;
		const ev = new dom.window.Event("click", { bubbles: true, cancelable: true });
		await act(async () => { link.dispatchEvent(ev); });
		assert.deepEqual(focused, ["work:Ab12"]);
		assert.equal(ev.defaultPrevented, true);
	});
	it("shows the empty state, not an error, for an empty ready list", async () => {
		await mount({ rows: [] });
		assert.match(document.body.textContent ?? "", /No activity yet/);
		assert.equal(document.querySelector("[role=alert]"), null);
	});
	it("the graph focus link and the activity target link are the manifests' own", () => {
		assert.equal(graph.links.focus("ent:abc"), "#/kb?focus=ent%3Aabc");
		assert.equal(activity.links.target("ent:abc"), "#/activity?target=ent%3Aabc");
	});
});
