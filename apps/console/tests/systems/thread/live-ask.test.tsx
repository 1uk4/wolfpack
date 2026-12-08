/** Seam: ThreadSession.applyDetail → settled → SettledAsk, fed four ask calls copied from live thread records (tests/fixtures/live-ask-calls.json). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];
const { createRoot } = await import("react-dom/client");
const { SettledAsk } = await import("../../../src/systems/thread/views/ask/SettledAsk.tsx");
const { ThreadSession } = await import("../../../src/systems/thread/model/session.ts");

const calls = JSON.parse(readFileSync(new URL("../../fixtures/live-ask-calls.json", import.meta.url), "utf8")) as { callId: string }[];
const at = "2026-12-08T09:00:00.000Z";
let root: Root | null = null;
afterEach(() => { if (root) act(() => root!.unmount()); root = null; document.body.innerHTML = ""; });

const settled = () => {
	const s = new ThreadSession({ api: { snapshotFirst: true } as never, id: "alpha/f" });
	s.applyDetail({ id: "alpha/f", wolf: "alpha", kind: "feature", title: "F", messages: [{ id: "m1", role: "assistant", text: "", at, tools: calls }], busy: false, lastEventId: 1, pendingCards: [] } as never);
	return s.getSnapshot().settled;
};
const render = (id: string): HTMLElement => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root!.render(<SettledAsk call={settled()[id]!} />));
	return host;
};
const text = (h: HTMLElement) => [...h.querySelectorAll("[data-testid=ask-record-line]")].map((l) => l.textContent);

describe("live ask records", () => {
	it("every live ask call becomes a settled record", () => {
		assert.deepEqual(Object.keys(settled()).sort(), calls.map((c) => c.callId).sort());
	});
	it("shows the picked option labels of a multi answer, not the work ids", () => {
		const h = render("toolu_01HzGNTF6x1R8m9r8rfZqW8E");
		assert.match(text(h).join(" "), /→ Subagent and thread messages start collapsed, Subagent panel header/);
		assert.doesNotMatch(text(h).join(" "), /work-wolfpack-lI3f5C1/);
	});
	it("shows four answered questions of one questionnaire as four lines", () => {
		const h = render("toolu_015M4P4K9sXZwmJA75zZPTa3");
		assert.equal(text(h).length, 4);
	});
	it("shows the Other text in quotes and free-text answers whole", () => {
		const h = render("toolu_01B5NDT4UVmCbNrYYYnNQkxV");
		assert.match(text(h).join("\n"), /other: "Well, I just realized/);
	});
	it("shows a replaced questionnaire as replaced", () => {
		const h = render("toolu_017M2RRhHmSi4g2h6zr1FvTL");
		assert.equal(h.querySelector("[data-testid=ask-record-header]")?.textContent, "Questions replaced by your message");
	});
});
