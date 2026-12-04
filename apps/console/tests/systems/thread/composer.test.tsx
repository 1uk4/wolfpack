/** Seam: src/systems/thread/views/Composer: the composer in a DOM against a fake session and a fake draft pref. */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
// React feature-detects `input` events with `'oninput' in document`; linkedom lacks it, so React would wait for IE-style polyfill events.
(dom.document as unknown as Record<string, unknown>).oninput = null;
(dom.window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false });
for (const k of ["KeyboardEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = (dom.window as unknown as Record<string, unknown>)[k];

// react-dom reads the DOM globals when it loads, so it comes after they are set.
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

function setup(status: "ready" | "streaming" = "ready", send: (i: { text: string }) => Promise<void> = async () => {}, graduating = false) {
	const calls = { send: [] as string[], steer: [] as string[], abort: 0 };
	const session = {
		send: async (i: { text: string }) => { calls.send.push(i.text); await send(i); },
		steer: async (t: string) => { calls.steer.push(t); },
		abort: async () => { calls.abort++; },
	};
	const store = { value: null as unknown, read: async () => store.value, write: async (v: unknown) => { store.value = v; } };
	const drafts = createDrafts(store, { debounceMs: 5 });
	const restoreRef = { current: null as ((t: string) => void) | null };
	const host = document.createElement("div");
	document.body.appendChild(host);
	const mount = async (st = status, key = "howler/f1") => {
		root ??= createRoot(host);
		await act(async () => { root!.render(<Composer session={session} status={st} draftKey={key} drafts={drafts} restoreRef={restoreRef} graduating={graduating} />); await tick(); });
	};
	const field = () => host.querySelector("[data-testid='composer-field']") as HTMLTextAreaElement;
	const main = () => host.querySelector("[data-testid='composer-main']") as HTMLButtonElement;
	const type = async (text: string) => {
		await act(async () => {
			// React tracks the value property on the node: set it through the prototype so the input event reads as a change.
			const proto = Object.getPrototypeOf(field()) as object;
			const set = Object.getOwnPropertyDescriptor(proto, "value")?.set;
			if (set) set.call(field(), text);
			else field().value = text;
			field().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			await tick();
		});
	};
	const press = async (n = 1) => {
		await act(async () => {
			for (let i = 0; i < n; i++) main().click();
			await tick();
		});
	};
	return { calls, store, drafts, restoreRef, host, mount, field, main, type, press };
}

describe("Composer", () => {
	it("while the bound feature is graduating, send is disabled and nothing goes out (TH-01.33)", async () => {
		const t = setup("ready", async () => {}, true);
		await t.mount();
		await t.type("too late");
		assert.equal(t.main().disabled, true);
		await t.press();
		assert.deepEqual(t.calls.send, []);
	});

	it("a double press sends the text once", async () => {
		const t = setup("ready", () => new Promise((r) => setTimeout(r, 40)));
		await t.mount();
		await t.type("hello");
		await t.press(2);
		assert.deepEqual(t.calls.send, ["hello"]);
		assert.equal(t.field().value, "");
	});

	it("while a turn runs: text makes the button Steer, an empty field makes it Stop", async () => {
		const t = setup("streaming");
		await t.mount();
		assert.equal(t.main().getAttribute("aria-label"), "Stop");
		await t.press();
		assert.equal(t.calls.abort, 1);
		await t.type("also check the lamp");
		assert.equal(t.main().getAttribute("aria-label"), "Steer");
		await t.press();
		assert.deepEqual(t.calls.steer, ["also check the lamp"]);
		assert.deepEqual(t.calls.send, []);
	});

	it("a refused send puts its text back ahead of what was typed since", async () => {
		const t = setup("ready", async () => {});
		await t.mount();
		await t.type("first try");
		await t.press();
		await t.type("and then");
		await act(async () => { t.restoreRef.current!("first try"); await tick(); });
		assert.equal(t.field().value, "first try\nand then");
	});

	it("a failed steer puts its text back ahead of what was typed since", async () => {
		const t = setup("streaming");
		await t.mount();
		await t.type("steer me");
		await t.press();
		assert.equal(t.field().value, "");
		await t.type("typed after");
		await act(async () => { t.restoreRef.current!("steer me"); await tick(); });
		assert.equal(t.field().value, "steer me\ntyped after");
	});

	it("restores the saved draft on mount and flushes the typed text on unmount", async () => {
		const t = setup();
		await t.mount();
		await t.type("unsent");
		await act(async () => { root!.unmount(); await tick(); });
		root = null;
		assert.deepEqual((t.store.value as Record<string, { t: string }>)["howler/f1"]?.t, "unsent");
		const again = setup();
		again.store.value = t.store.value;
		await again.mount();
		assert.equal(again.field().value, "unsent");
	});

	it("keeps working when the draft pref throws", async () => {
		const t = setup();
		t.store.read = async () => { throw new Error("offline"); };
		t.store.write = async () => { throw new Error("offline"); };
		await t.mount();
		await t.type("still sends");
		await t.press();
		assert.deepEqual(t.calls.send, ["still sends"]);
	});
});
