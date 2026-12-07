/** A row shows an icon named by its type (title and aria-label), the wolf mark, a ×N count, and fills the width. */
import "../../helpers/dom.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const { ActivityHistoryView } = await import("../../../src/systems/activity/views/ActivityHistoryView.tsx");
let root: Root | null = null;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; document.body.innerHTML = ""; });

describe("activity row", () => {
	it("draws a typed icon, a wolf mark, a merged count, and no max-width cap", async () => {
		const mk = (id: string, ts: number) => ({ id, source: "activity", ts, verb: "memory-observe", actor: { kind: "wolf", wolf: "alpha" }, domain: "d1" });
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityHistoryView status="ready" rows={[mk("1", 2), mk("2", 1)] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />));
		const rows = document.querySelectorAll('[data-testid="activity-row"]');
		assert.equal(rows.length, 1);
		const icon = rows[0]!.querySelector("button[aria-label]")!;
		assert.equal(icon.getAttribute("aria-label"), "memory-observe: Memory observation: the wolf noted something from this conversation into its pool.");
		assert.ok(rows[0]!.querySelector('[data-testid="orchestrator-icon"]'));
		assert.match(rows[0]!.textContent ?? "", /×2/);
		assert.doesNotMatch(document.querySelector('[data-testid="activity-history"]')!.className, /max-w-/);
	});
	it("a subagent row names the subagent, not the parent thread", async () => {
		const row = { id: "s1", source: "activity", ts: 1, verb: "subagent-spawned", actor: { kind: "subagent", wolf: "alpha", threadId: "alpha/sub-1", subagent: "scout-x", parentThreadId: "alpha/home" }, target: { kind: "thread", id: "alpha/home" } };
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />));
		const text = document.querySelector('[data-testid="activity-row"]')!.textContent ?? "";
		assert.match(text, /scout-x/);
		assert.doesNotMatch(text, /alpha\/home/);
	});
	it("lays a row out in two compact lines: icon on the left, wolf over title, domain over time on the right", async () => {
		const row = { id: "w1", source: "activity", ts: Date.now() - 60_000, verb: "contribution", actor: { kind: "wolf", wolf: "alpha" }, target: { kind: "work-item", id: "work-acme-x", title: "A long title" }, workspace: "acme" };
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />));
		const li = document.querySelector('[data-testid="activity-row"]')!;
		assert.ok(li.firstElementChild!.matches("button[aria-label]"), "the type icon comes first");
		const top = li.querySelector('[data-testid="activity-row-top"]')!;
		const bottom = li.querySelector('[data-testid="activity-row-bottom"]')!;
		assert.match(top.textContent ?? "", /alpha/);
		assert.match(top.textContent ?? "", /acme/);
		assert.match(bottom.textContent ?? "", /A long title/);
		assert.ok(bottom.querySelector("time"), "the time sits on the second line");
	});
	it("a resumed subagent row keeps the subagent name and adds a resumed badge", async () => {
		const row = { id: "r1", source: "activity", ts: 1, verb: "subagent-resumed", actor: { kind: "subagent", wolf: "alpha", threadId: "alpha/sub-1", subagent: "scout-x", parentThreadId: "alpha/home" }, target: { kind: "thread", id: "alpha/home" } };
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />));
		assert.equal(document.querySelector('[data-testid="activity-open-subagent"]')!.textContent, "scout-x");
		assert.equal(document.querySelector('[data-testid="activity-resumed-badge"]')?.textContent, "resumed");
	});
});

describe("subagent row bot icon", () => {
	it("puts a Bot icon right before the subagent name", async () => {
		const row = { id: "b1", source: "activity", ts: 1, verb: "subagent-spawned", actor: { kind: "subagent", wolf: "alpha", threadId: "alpha/sub-1", subagent: "scout-x", parentThreadId: "alpha/home" }, target: { kind: "thread", id: "alpha/home" } };
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />));
		const link = document.querySelector('[data-testid="activity-open-subagent"]')!;
		const bot = link.previousElementSibling!;
		assert.ok(bot.matches("svg.lucide-bot"), "a Bot icon sits before the name");
		assert.equal(bot.getAttribute("aria-hidden"), "true");
	});
});

describe("work item row title", () => {
	it("shows the resolved title for a work target without one, the id until then", async () => {
		const { WorkChipProvider } = await import("../../../src/shared/ui/work-id-chip.tsx");
		// Radix's presence and popper need these; the shared test DOM leaves them out.
		const g = globalThis as Record<string, unknown>;
		g.getComputedStyle ??= () => ({ animationName: "none", display: "block", getPropertyValue: () => "" });
		g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
		const row = { id: "t1", source: "activity", ts: 1, verb: "shipped", actor: { kind: "wolf", wolf: "alpha" }, target: { kind: "work-item", id: "work-acme-abc1234" } };
		const load = async () => ({ title: "Ship the gamma report", kind: "task", stage: "done" });
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<WorkChipProvider href={(i) => `#${i}`} load={load}><ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} onOpenWork={() => {}} /></WorkChipProvider>));
		await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
		const link = document.querySelector('[data-testid="activity-open-work"]')!;
		assert.equal(link.textContent, "Ship the gamma report");
	});
	it("the type icon has no native title: it would double the tooltip on hover (the tap-to-open is checked in a browser; Radix's popper needs a real layout)", async () => {
		const row = { id: "t1", source: "activity", ts: 1, verb: "shipped", actor: { kind: "wolf", wolf: "alpha" }, domain: "d1" };
		root = createRoot(document.body.appendChild(document.createElement("div")));
		await act(async () => root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />));
		const icon = document.querySelector('[data-testid="activity-row"] button[aria-label]') as HTMLElement;
		assert.equal(icon.getAttribute("title"), null);
	});
});
