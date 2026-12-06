/** The Activity page: rows link to their graph node, Load more hands over the cursor, Apply turns an `until` day into the end of that UTC day, and the graph focus link matches the graph manifest. */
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
	await act(async () => root!.render(<ActivityHistoryView status="ready" rows={rows} filters={{}} graphHref={graph.links.focus} onApply={() => {}} onMore={() => {}} onRetry={() => {}} {...props} />));
}

describe("activity page", () => {
	it("links a row to its graph node only where the map has one, and Load more hands over the cursor", async () => {
		const more: string[] = [];
		await mount({ nextCursor: "c2", onMore: (c: string) => more.push(c) });
		const rowEls = [...document.querySelectorAll("[data-testid=activity-row]")];
		assert.equal(rowEls[0]!.querySelector("a")?.getAttribute("href"), "#/kb?focus=work%3AAb12");
		assert.equal(rowEls[1]!.querySelector("a"), null);
		await act(async () => { (document.querySelector("[data-testid=activity-more]") as HTMLElement).click(); });
		assert.deepEqual(more, ["c2"]);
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
		assert.match(document.body.textContent ?? "", /No activity matches these filters/);
		assert.equal(document.querySelector("[role=alert]"), null);
	});
	it("Apply sends `until` as the end of that UTC day", async () => {
		const applied: Record<string, string>[] = [];
		await mount({ filters: { verb: "shipped" }, onApply: (f: Record<string, string>) => applied.push(f) });
		await act(async () => (document.querySelector("[aria-expanded]") as HTMLElement).click());
		(document.querySelector("input[name=until]") as HTMLInputElement).value = "2026-11-03";
		await act(async () => { document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.equal(applied[0]?.until, String(Date.UTC(2026, 10, 3, 23, 59, 59, 999)));
		assert.equal(applied[0]?.verb, "shipped");
	});
	it("the graph focus link and the activity target link are the manifests' own", () => {
		assert.equal(graph.links.focus("ent:abc"), "#/kb?focus=ent%3Aabc");
		assert.equal(activity.links.target("ent:abc"), "#/activity?target=ent%3Aabc");
	});
});

describe("activity filters start collapsed", () => {
	it("a scope (locked actor) and applied filters show a count, not an open form", async () => {
		await mount({ filters: { verb: "shipped" }, actorLocked: "howler" });
		assert.equal(document.querySelector("[data-testid=activity-filters]"), null);
		assert.equal(document.querySelector("[aria-expanded]")?.getAttribute("aria-expanded"), "false");
		assert.match(document.querySelector("[aria-expanded]")?.textContent ?? "", /Filters1/);
	});
});

describe("Filters badge with a wolf in scope", () => {
	it("does not count the locked actor", async () => {
		await mount({ actorLocked: "howler", filters: { actor: "howler" } });
		assert.equal(document.querySelector("[aria-label$='active']"), null);
	});
});
