/** Seam: src/systems/thread/views/ask/AskMounts (AskDock) on a phone: a full-screen layer, put away to a reopen strip (TH-11.5). */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node", "HTMLInputElement", "HTMLTextAreaElement"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { AskDock } = await import("../../../src/systems/thread/views/ask/AskMounts.tsx");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { createQueryClient } = await import("../../../src/shared/query/query-client.ts");
const { RuntimeContext } = await import("../../../src/shared/app/app.tsx");

let root: Root | null = null;
afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

const pending = { callId: "c1", threadId: "t", raisedAt: "2026-12-03T09:00:00.000Z", card: { tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] } };

it("on a phone the sheet is a full-screen dialog; putting it away leaves a reopen strip that brings it back", async () => {
	const rt = { client: { api: { threads: { putCardNote: async () => ({}) } }, prefs: { read: async () => ({ value: [] }) } } } as never;
	const ctx = { id: "t", snapshot: { cards: [pending] }, session: { skipCard: async () => undefined } } as never;
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => root!.render(<RuntimeContext.Provider value={rt}><QueryClientProvider client={createQueryClient()}><AskDock ctx={ctx} /></QueryClientProvider></RuntimeContext.Provider>));
	assert.ok(document.querySelector('[data-testid="ask-sheet-modal"][role="dialog"]'));
	const away = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Put the questions away")!;
	await act(async () => { (away as HTMLElement).click(); });
	assert.equal(document.querySelector('[data-testid="ask-sheet-modal"]'), null);
	const strip = document.querySelector('[data-testid="ask-reopen"]') as HTMLElement;
	assert.equal(strip.textContent, "Questions waiting. Tap to answer.");
	await act(async () => { strip.click(); });
	assert.ok(document.querySelector('[data-testid="ask-sheet-modal"]'));
});
