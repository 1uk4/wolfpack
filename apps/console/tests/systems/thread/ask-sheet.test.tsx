/** Seam: src/systems/thread/views/ask/AskSheet over a fake client.api.threads: Next / Submit / Send anyway through the real hooks (TH-11.10, .14, .15). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.document as unknown as Record<string, unknown>).oninput = null;
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node", "HTMLInputElement", "HTMLTextAreaElement"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { V1ClientError } = await import("@wolfpack/client");
const { AskSheet } = await import("../../../src/systems/thread/views/ask/AskSheet.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../../../src/shared/query/query-client.ts");
const { RuntimeContext } = await import("../../../src/shared/app/app.tsx");

let root: Root | null = null;
let qc: ReturnType<typeof createQueryClient> | null = null;
afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	qc?.clear();
	root = null;
	document.body.innerHTML = "";
});

const card = {
	tool: "ask",
	paged: true,
	fields: [
		{ id: "a", kind: "free-text", label: "Name?" },
		{ id: "b", kind: "free-text", label: "Why?" },
	],
	steps: [{ fields: ["a"] }, { fields: ["b"] }],
};
const pending = { callId: "c1", threadId: "t", raisedAt: "2026-12-03T09:00:00.000Z", card } as never;

interface Calls { save: unknown[]; submit: unknown[] }
async function show(opts: { save?: () => Promise<unknown>; submit?: () => Promise<unknown> } = {}): Promise<{ host: HTMLElement; calls: Calls }> {
	const calls: Calls = { save: [], submit: [] };
	const threads = {
		saveCardPage: async (a: unknown) => { calls.save.push(a); return opts.save ? opts.save() : {}; },
		submitCard: async (a: unknown) => { calls.submit.push(a); return opts.submit ? opts.submit() : {}; },
		putCardNote: async () => ({}),
		getCard: async () => pending,
	};
	const rt = { client: { api: { threads }, prefs: { read: async () => ({ value: [] }) } } } as never;
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(
		<RuntimeContext.Provider value={rt}><QueryClientProvider client={(qc = createQueryClient())}><AskSheet threadId="t" pending={pending} /></QueryClientProvider></RuntimeContext.Provider>,
	));
	return { host, calls };
}
const type = (el: Element, text: string) => act(() => {
	const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set;
	set?.call(el, text);
	el.dispatchEvent(new window.Event("input", { bubbles: true }));
});
const button = (host: HTMLElement, name: RegExp) => [...host.querySelectorAll("button")].find((b) => name.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))!;
const press = (host: HTMLElement, name: RegExp) => act(async () => { button(host, name).click(); });

describe("AskSheet", () => {
	it("Submit on the last page posts once even when pressed twice, with the page's answers", async () => {
		let release: () => void = () => {};
		const { host, calls } = await show({ submit: () => new Promise((r) => { release = () => r({}); }) });
		await type(host.querySelector("input[type=text]")!, "Ada");
		await press(host, /^Next$/);
		await type(host.querySelector("input[type=text]")!, "because");
		await act(async () => { button(host, /^Submit$/).click(); button(host, /^Submit$/).click(); });
		assert.equal(calls.submit.length, 1);
		await act(async () => release());
	});

	it("shows 'This question set is gone.' and stays on the page when saving the page is a 404", async () => {
		const { host } = await show({ save: async () => { throw new V1ClientError("not_found", "gone", undefined, undefined, 404); } });
		await type(host.querySelector("input[type=text]")!, "Ada");
		await press(host, /^Next$/);
		assert.match(host.querySelector("[role=alert]")?.textContent ?? "", /This question set is gone\./);
		assert.ok(host.querySelector("input[type=text]"));
	});

	it("with a question unanswered and a note typed, the first press arms 'Send anyway?' and the second sends the note once", async () => {
		const { host, calls } = await show();
		await press(host, /^Next$/); // page 1 saved with Q1 blank is allowed only with a note; type one first
		await type(host.querySelector("textarea")!, "just a note");
		await press(host, /^Next$/);
		await press(host, /^Submit$|Send anyway/);
		assert.equal(calls.submit.length, 0);
		assert.match(button(host, /Send anyway/)?.getAttribute("aria-label") ?? "", /isn't answered|aren't answered/);
		await press(host, /Send anyway/);
		assert.equal(calls.submit.length, 1);
		assert.equal((calls.submit[0] as { body: { note: { text: string } } }).body.note.text, "just a note");
	});
});
