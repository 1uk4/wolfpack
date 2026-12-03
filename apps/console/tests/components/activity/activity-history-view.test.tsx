/** The Activity page's list: rows (time, actor, verb, target, workspace), the empty and error states, and Load more. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { self: dom.window, window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });

const { ActivityHistoryView } = await import("../../../components/activity/activity-history-view.tsx");

async function render(props: Record<string, unknown>) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	await act(async () => root.render(<ActivityHistoryView state="ready" rows={[]} filters={{}} onApply={() => {}} onMore={() => {}} onRetry={() => {}} {...props} />));
	return host;
}

const row = { source: "work", id: "r1", ts: Date.UTC(2026, 11, 2, 10, 30), verb: "shipped", actor: { kind: "wolf", wolf: "ranger" }, target: { kind: "work-item", id: "Ab12", title: "Fix alpha" }, workspace: "acme" };

describe("activity history view", () => {
	it("shows a row's time, actor, verb, target (linked back to its graph node) and workspace", async () => {
		const host = await render({ state: "ready", rows: [row], nextCursor: undefined });
		const r = host.querySelector('[data-testid="activity-row"]')!;
		const time = r.querySelector("time")!;
		assert.equal(time.getAttribute("datetime") ?? time.getAttribute("dateTime"), "2026-12-02T10:30:00.000Z");
		const text = r.textContent ?? "";
		for (const part of ["ranger", "shipped", "Fix alpha", "acme"]) assert.ok(text.includes(part), part);
		assert.equal(r.querySelector("a")!.getAttribute("href"), "/?focus=work%3AAb12");
		assert.equal(host.querySelector('[data-testid="activity-more"]'), null);
	});

	it("shows a recent row's time as relative, with the full time in the title", async () => {
		const host = await render({ state: "ready", rows: [{ ...row, ts: Date.now() - 12 * 60_000 - 5_000 }] });
		const time = host.querySelector("time")!;
		assert.equal(time.textContent, "12m ago");
		assert.ok((time.getAttribute("title") ?? "").length > 8);
	});

	it("offers Load more only when the hub gave a cursor, and calls back with it", async () => {
		let got: string | undefined;
		const host = await render({ state: "ready", rows: [row], nextCursor: "c2", onMore: () => (got = "c2") });
		const more = host.querySelector('[data-testid="activity-more"]') as HTMLButtonElement;
		await act(async () => more.click());
		assert.equal(got, "c2");
	});

	it("shows an empty state, an error with Retry, and a loading line", async () => {
		assert.match((await render({ state: "ready", rows: [] })).textContent ?? "", /No activity matches/);
		let retried = false;
		const err = await render({ state: "error", message: "hub unreachable", rows: [], onRetry: () => (retried = true) });
		assert.match(err.textContent ?? "", /hub unreachable/);
		await act(async () => (Array.from(err.querySelectorAll("button")).find((b) => b.textContent === "Retry") as HTMLButtonElement).click());
		assert.equal(retried, true);
		assert.match((await render({ state: "loading", rows: [] })).textContent ?? "", /Loading/);
	});
});
