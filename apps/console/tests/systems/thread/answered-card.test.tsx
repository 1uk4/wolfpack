/** Seam: src/systems/thread/views/ask/answered-card (AnsweredCard): the read-only record of a settled ask; never graded. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { AnsweredCard } = await import("../../../src/systems/thread/views/ask/answered-card.tsx");
const { dismissedAnswer } = await import("../../../src/systems/thread/model/ask-answer.ts");

let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

const base = { question: "Pick one?", options: [{ index: 1, label: "Alpha" }, { index: 2, label: "Beta" }], answers: [{ index: 2, label: "Beta", value: "Beta" }] };
const show = (answer: Record<string, unknown>, input?: unknown): HTMLElement => {
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	act(() => root!.render(<AnsweredCard answer={{ ...base, ...answer } as never} input={input} />));
	return host;
};

describe("AnsweredCard", () => {
	it("shows a dismissed ask as the question plus skipped, with no options", () => {
		const host = show({ ...dismissedAnswer("Pick one?"), options: [] });
		assert.equal(host.textContent, "Pick one? — skipped");
	});
	it("shows every option and selects only the picked one", () => {
		const rows = Array.from(show({}).querySelectorAll("li"));
		assert.deepEqual(rows.map((r) => [r.textContent, r.getAttribute("data-selected")]), [["Alpha", "false"], ["Beta", "true"]]);
	});
	it("matches descriptions by 1-based index, and renders without input", () => {
		const input = { options: [{ label: "Alpha", description: "first" }, { label: "Beta", description: "second" }] };
		const rows = Array.from(show({}, input).querySelectorAll("li"));
		assert.match(rows[0]!.textContent!, /first/);
		assert.match(rows[1]!.textContent!, /second/);
		act(() => root!.unmount());
		assert.doesNotMatch(show({}).textContent!, /first|second/);
	});
	it("shows Other and free text in curly quotes, Other as a selected row in the list", () => {
		const host = show({ other: "mine", text: "line one" });
		const other = host.querySelector('[data-testid="answered-other"]')!;
		assert.equal(other.textContent, "“mine”");
		assert.equal(other.getAttribute("data-selected"), "true");
		assert.equal(other.closest("ul")!.querySelectorAll("li").length, 3);
		assert.match(host.textContent!, /“line one”/);
	});
	it("shows raw HTML as text", () => {
		const host = show({ question: "Use <button> here?" }, { details: "see <Foo bar>" });
		assert.match(host.textContent!, /Use <button> here\?/);
		assert.match(host.textContent!, /see <Foo bar>/);
		assert.equal(host.querySelector("button[type=submit], foo"), null);
	});
	it("shows confidence with its rail only when set, and never grades", () => {
		const host = show({ confidence: 70 });
		assert.equal(host.querySelector('[data-testid="answered-confidence"]')!.textContent, "70%");
		assert.ok(host.querySelector('[data-testid="confidence-rail"]'));
		assert.doesNotMatch(host.textContent!, /correct|incorrect|Why|didn't know/i);
		act(() => root!.unmount());
		const none = show({});
		assert.equal(none.querySelector('[data-testid="answered-confidence"]'), null);
		assert.equal(none.querySelector('[data-testid="confidence-rail"]'), null);
	});
	it("labels a note-only record as YOUR THINKING", () => {
		// The collapsible does not mount under linkedom, so this one renders to static markup.
		const html = renderToStaticMarkup(<AnsweredCard answer={{ ...base, note: "hmm" } as never} />);
		assert.match(html, /data-testid="your-thinking"[\s\S]*YOUR THINKING/);
	});
	it("has no options area without options or Other", () => {
		assert.equal(show({ options: [], answers: [] }).querySelector("ul"), null);
	});
});
