/** Seam: src/systems/thread/views/Composer with dictation: the mic, the bar, and Send while dictating, against a fake dictation env. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
(dom.document as unknown as Record<string, unknown>).oninput = null;
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

const { createRoot } = await import("react-dom/client");
const { Composer } = await import("../../../src/systems/thread/views/Composer.tsx");
const { createDrafts } = await import("../../../src/systems/thread/model/drafts.ts");

const tick = () => new Promise((r) => setTimeout(r, 15));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
	document.body.innerHTML = "";
});

function setup(token: { state: "ok"; token: string } | { state: "not_configured" }) {
	const sent: string[] = [];
	const sockets: { onopen: (() => void) | null; onmessage: ((e: { data: string }) => void) | null; onclose: ((e: { code: number }) => void) | null; sent: unknown[] }[] = [];
	const env = {
		mint: async () => token,
		mintFresh: async () => token,
		refresh: () => {},
		getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
		audioContext: () => ({ state: "suspended", resume: async () => {}, suspend: async () => {}, createMediaStreamSource: () => ({ connect: () => {}, disconnect: () => {} }) }),
		workletNode: async () => ({ port: { onmessage: null }, connect: () => {}, disconnect: () => {} }),
		openSocket: () => {
			const s: (typeof sockets)[number] & { send(d: unknown): void; close(): void } = { onopen: null, onmessage: null, onclose: null, sent: [], send(d: unknown) { s.sent.push(d); }, close() { s.onclose?.({ code: 1000 }); } };
			sockets.push(s);
			return s;
		},
	};
	const session = { send: async (i: { text: string }) => { sent.push(i.text); }, steer: async () => {}, abort: async () => {} };
	const store = { read: async () => null, write: async () => {} };
	const drafts = createDrafts(store, { debounceMs: 5 });
	const host = document.createElement("div");
	document.body.appendChild(host);
	const mount = async () => {
		root ??= createRoot(host);
		await act(async () => {
			root!.render(<Composer session={session} status="ready" draftKey="howler/f1" drafts={drafts} restoreRef={{ current: null }} dictationEnv={env} />);
			await tick();
		});
	};
	const q = (id: string) => host.querySelector(`[data-testid='${id}']`) as HTMLElement | null;
	const click = async (id: string) => { await act(async () => { q(id)!.click(); await tick(); }); };
	return { sent, sockets, mount, q, click, host };
}

describe("Composer dictation", () => {
	it("when a run ends the cursor is in the field, after the words", async () => {
		const t = setup({ state: "ok", token: "t" });
		await t.mount();
		const field = t.q("composer-field") as HTMLTextAreaElement;
		const calls: string[] = [];
		field.focus = () => void calls.push("focus");
		field.setSelectionRange = (a: number) => void calls.push(`caret:${a}`);
		await t.click("mic-button");
		const s = t.sockets[0]!;
		await act(async () => { s.onopen?.(); s.onmessage?.({ data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: "hi there" }] } }) }); await tick(); });
		await t.click("composer-main");
		await act(async () => { s.onclose?.({ code: 1000 }); await tick(); });
		assert.deepEqual(calls, ["focus", "caret:0", "focus", "caret:8"]);
	});

	it("with no speech-to-text key the mic says where to add one", async () => {
		const t = setup({ state: "not_configured" });
		await t.mount();
		assert.equal(t.q("mic-hint"), null);
		await t.click("mic-button");
		assert.equal(t.q("mic-hint")?.textContent, "Add a speech-to-text key in Settings");
		assert.equal(t.q("dictation-bar"), null);
	});

	it("Send while dictating only finishes the run: the words land in the field, and the next press sends", async () => {
		const t = setup({ state: "ok", token: "t" });
		await t.mount();
		await t.click("mic-button");
		const s = t.sockets[0]!;
		await act(async () => { s.onopen?.(); s.onmessage?.({ data: JSON.stringify({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: "hello there" }] } }) }); await tick(); });
		assert.ok(t.q("dictation-bar"));
		assert.equal(t.q("composer")!.getAttribute("data-dictating"), "true");
		await t.click("composer-main");
		assert.deepEqual(t.sent, []);
		await act(async () => { s.onclose?.({ code: 1000 }); await tick(); });
		assert.equal((t.q("composer-field") as HTMLTextAreaElement).value, "hello there");
		assert.equal(t.q("dictation-bar"), null);
		await t.click("composer-main");
		assert.deepEqual(t.sent, ["hello there"]);
	});
});
