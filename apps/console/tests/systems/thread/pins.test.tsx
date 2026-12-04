/** Seam: systems/thread pins (TH-21.1–21.2, 21.7): which objects the pinned strip lists, and how the strip draws each kind. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });

const { derivePins } = await import("../../../src/systems/thread/model/pins.ts");
const { PinnedStrip } = await import("../../../src/systems/thread/views/PinnedStrip.tsx");

let root: Root | null = null;
afterEach(() => { if (root) act(() => root!.unmount()); root = null; document.body.innerHTML = ""; });

const obj = (objectId: string, objectType: string, data: unknown, extra: Record<string, unknown> = {}) => ({ type: "object", id: objectId, objectId, objectType, rev: 1, data, ...extra });
const msg = (id: string, ...parts: unknown[]) => ({ id, role: "assistant" as const, parts: parts as never[] });

const checklist = (title: string) => ({ title, items: [{ id: "a", label: "Wire it", state: "done" }, { id: "b", label: "Test it", state: "todo" }] });
const decision = { title: "Which lamp", options: [{ id: "x", label: "LED" }, { id: "y", label: "Halogen" }], chosen: "x", rationale: "Cooler." };
const graph = { nodes: [{ id: "n1", label: "Plan", kind: "step", status: "done" }, { id: "n2", label: "Build", kind: "step", status: "todo" }], edges: [{ from: "n2", to: "n1" }] };
const view = { kind: "work", id: "work-wolfpack-abc1234", title: "The lamp task" };

describe("derivePins", () => {
	it("keeps only the newest checklist, decision and graph but every view", () => {
		const pins = derivePins([
			msg("m1", obj("c1", "checklist", checklist("Old"), { recency: 1 }), obj("v1", "view", view, { recency: 2 }), obj("v2", "view", { ...view, id: "work-wolfpack-def5678" }, { recency: 3 })),
			msg("m2", obj("c2", "checklist", checklist("New"), { recency: 4 }), obj("d1", "decision", decision, { recency: 5 }), obj("g1", "graph", graph, { recency: 6 })),
		]);
		assert.deepEqual(pins.map((p: { objectId: string }) => p.objectId).sort(), ["c2", "d1", "g1", "v1", "v2"]);
	});

	it("leaves out an object the agent unpinned, and an object the owner dismissed until a higher pinRev", () => {
		const parts = [msg("m1", obj("c1", "checklist", checklist("A"), { pinned: false, pinRev: 2 }), obj("d1", "decision", decision, { pinRev: 1 }))];
		assert.deepEqual(derivePins(parts).map((p: { objectId: string }) => p.objectId), ["d1"]);
		assert.deepEqual(derivePins(parts, new Map([["d1", 1]])).map((p: { objectId: string }) => p.objectId), []);
		const repinned = [msg("m1", obj("d1", "decision", decision, { pinRev: 2 }))];
		assert.deepEqual(derivePins(repinned, new Map([["d1", 1]])).map((p: { objectId: string }) => p.objectId), ["d1"]);
	});

	it("takes the highest rev of an object shown twice", () => {
		const pins = derivePins([msg("m1", obj("c1", "checklist", checklist("First"))), msg("m2", obj("c1", "checklist", checklist("Second"), { rev: 2 }))]);
		assert.equal(pins.length, 1);
		assert.equal((pins[0] as { data: { title: string } }).data.title, "Second");
	});

	it("skips an object whose data does not fit its type", () => {
		assert.deepEqual(derivePins([msg("m1", obj("c1", "checklist", { items: "nope" }))]), []);
	});
});

async function show(el: React.ReactElement): Promise<HTMLElement> {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => { root!.render(el); });
	return host;
}

describe("PinnedStrip", () => {
	const pins = () => derivePins([msg("m1", obj("c1", "checklist", checklist("Lamp steps"), { recency: 1 }), obj("d1", "decision", decision, { recency: 2 }), obj("g1", "graph", graph, { recency: 3 }), obj("v1", "view", view, { recency: 4 }))]);

	it("draws a chip per pinned kind with its summary", async () => {
		const host = await show(<PinnedStrip pins={pins()} taskId="work-wolfpack-abc1234" />);
		const chips = Array.from(host.querySelectorAll("[data-testid='pin-chip']")).map((c) => c.textContent ?? "");
		assert.equal(chips.length, 5);
		assert.ok(chips.some((c) => /Lamp steps.*1\/2/.test(c)), "checklist with progress");
		assert.ok(chips.some((c) => /Which lamp.*LED/.test(c)), "decision with the chosen option");
		assert.ok(chips.some((c) => /1\/2/.test(c) && /[Gg]raph|Plan|Build/.test(c)), "graph with progress");
		assert.ok(chips.some((c) => /The lamp task/.test(c)), "view with its title");
		assert.ok(chips.some((c) => /work-wolfpack-abc1234/.test(c)), "bound task chip");
	});

	it("keeps pinned checklists beside the task chip when a task is bound", async () => {
		const host = await show(<PinnedStrip pins={pins()} taskId="work-wolfpack-abc1234" />);
		assert.equal(host.querySelectorAll("[data-testid='pin-chip']").length, 5);
		assert.match(host.textContent ?? "", /Lamp steps/);
	});

	it("is read-only with no close buttons when no dismiss handler is given, and offers one per chip when it is", async () => {
		const ro = await show(<PinnedStrip pins={pins()} />);
		assert.equal(ro.querySelectorAll("[aria-label^='Hide']").length, 0);
		act(() => root!.unmount());
		const dismissed: string[] = [];
		const host = await show(<PinnedStrip pins={pins()} onDismiss={(id: string) => dismissed.push(id)} />);
		const buttons = host.querySelectorAll("[aria-label^='Hide']");
		assert.equal(buttons.length, 4);
		await act(async () => { (buttons[0] as HTMLElement).click(); });
		assert.equal(dismissed.length, 1);
	});

	it("labels the task chip with the feature title and progress, and a click reports the task id", async () => {
		const opened: string[] = [];
		const host = await show(<PinnedStrip pins={[]} taskId="work-wolfpack-abc1234" taskLabel="Lamp feature · 1/3 done" onTaskOpen={(id: string) => opened.push(id)} />);
		const chip = host.querySelector("[data-testid='pin-chip']")!;
		assert.match(chip.textContent ?? "", /Lamp feature · 1\/3 done/);
		await act(async () => { (chip.querySelector("button") as HTMLElement).click(); });
		assert.deepEqual(opened, ["work-wolfpack-abc1234"]);
	});

	it("renders nothing with no pins and no task", async () => {
		const host = await show(<PinnedStrip pins={[]} />);
		assert.equal(host.querySelector("[data-testid='pinned-strip']"), null);
	});
});
