import { button, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { WolfPage } = await import("../../src/systems/pack/views/wolves.tsx");
afterEach(unmountView);

/** Types into a React-controlled field: the native setter, then an input event. */
function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
	el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
}

function fakeApi() {
	const calls = { put: [] as unknown[][], reset: [] as unknown[][], retire: [] as unknown[][], update: [] as unknown[][], restart: [] as unknown[] };
	const prompts = [
		{ id: "wolf.greeting", group: "Wolf", label: "Greeting", editable: true, text: "Hello", source: "default", etag: "p1" },
		{ id: "memory.observe", group: "Memory", label: "Observe", editable: true, text: "Watch", source: "override", etag: "m1" },
	];
	const api = {
		wolves: {
			get: async () => ({ revision: 4, etag: "e.4", wolf: { machine: "acme", status: "active", persona: { color: "#aabbcc" } } }),
			listPrompts: async () => ({ prompts }),
			putPrompts: async (...a: unknown[]) => { calls.put.push(a); return { ...prompts[0], text: "Hi", source: "override", etag: "p2" }; },
			resetPrompt: async (...a: unknown[]) => { calls.reset.push(a); return prompts[1]; },
			retire: async (...a: unknown[]) => { calls.retire.push(a); return { reassigned: [], released: [] }; },
			update: async (...a: unknown[]) => { calls.update.push(a); return { revision: 5, etag: "e.5", wolf: {} }; },
			restart: async (a: unknown) => { calls.restart.push(a); return {}; },
		},
	};
	return { api, calls };
}

describe("Pack wolf page", () => {
	it("saves a prompt with the etag it loaded, and filters prompts by scope", async () => {
		const f = fakeApi();
		const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api: f.api });
		assert.match(text(m.host), /Greeting/);
		await act(async () => { button(m.host, /^memory$/i)!.click(); await tick(); });
		assert.doesNotMatch(text(m.host), /Greeting/);
		assert.match(text(m.host), /Observe/);
		await act(async () => { button(m.host, /^wolf$/i)!.click(); await tick(); });
		await act(async () => { button(m.host, /greeting/i)!.click(); await tick(); });
		await act(async () => { button(m.host, /^edit$/i)!.click(); await tick(); });
		const ta = m.host.querySelector("textarea") as HTMLTextAreaElement;
		await act(async () => { typeInto(ta, "Hi"); await tick(); });
		await act(async () => { button(m.host, /^save$/i)!.click(); await tick(); });
		assert.deepEqual(f.calls.put[0], [{ path: { name: "alpha", id: "wolf.greeting" }, body: { text: "Hi" } }, { ifMatch: "p1" }]);
	});

	it("retires with the wolf to reassign work to, and shows plain text when the wolf-host settings fail to load", async () => {
		const f = fakeApi();
		const m = await mountView(<WolfPage name="alpha" />, { hash: "#/pack?section=wolves&wolf=alpha", api: f.api });
		assert.match(text(m.host), /Couldn.t load this wolf.s model settings/);
		assert.doesNotMatch(text(m.host), /\/v1\//);
		const reassign = m.host.querySelector("input[aria-label='Reassign work to']") as HTMLInputElement;
		await act(async () => { typeInto(reassign, "beta"); await tick(); });
		await act(async () => { button(m.host, /^retire$/i)!.click(); await tick(); });
		await act(async () => { button(m.host, /^confirm retire$/i)!.click(); await tick(); });
		assert.deepEqual(f.calls.retire[0], [{ path: { name: "alpha" }, body: { reassignTo: "beta" } }, { ifMatch: "e.4" }]);
	});
});
