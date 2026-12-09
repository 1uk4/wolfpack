import { createConnectionStore, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, describe, it } from "node:test";

const { ModelsSection } = await import("../../src/systems/settings/views/models.tsx");
const { KeyboardSection } = await import("../../src/systems/settings/views/keyboard.tsx");

afterEach(unmountView);

const catalog = {
	source: "builtin",
	models: [
		{ provider: "anthropic", id: "claude-opus-5-5", label: "Claude Opus 5.5", contextWindow: 1_000_000 },
		{ provider: "anthropic", id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", contextWindow: 200_000, default: true },
	],
};
const api = { models: { list: async () => catalog } };
function fakePrefs(initial: Record<string, unknown>) {
	const state = { value: initial as unknown, writes: [] as unknown[] };
	return { state, read: async () => ({ value: state.value, cached: false, asOf: "" }), write: async (_k: string, v: unknown) => { state.writes.push(structuredClone(v)); state.value = v; } };
}
const Ev = () => (globalThis.window as unknown as { Event: typeof Event }).Event;
const click = (el: Element) => act(async () => { el.dispatchEvent(new (Ev())("click", { bubbles: true })); await tick(); });
const btn = (host: Element, re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "") || re.test(b.getAttribute("aria-label") ?? "")) as HTMLButtonElement;

describe("settings models", () => {
	it("preselects the catalog default and saves a pick as defaultModel without dropping other keys", async () => {
		const prefs = fakePrefs({ appearance: { mode: "dark" } });
		const m = await mountView(<ModelsSection />, { hash: "#/settings", api, prefs });
		assert.match(btn(m.host, /New-session default model/).textContent!, /Claude Sonnet 5\.5/);
		await click(btn(m.host, /New-session default model/));
		await click([...document.body.querySelectorAll("li button")].find((b) => /Opus/.test(b.textContent ?? ""))!);
		assert.deepEqual(prefs.state.writes.at(-1), { appearance: { mode: "dark" }, defaultModel: "claude-opus-5-5" });
	});

	it("shows a stored id missing from the catalog as unavailable and disables the picker offline", async () => {
		const prefs = fakePrefs({ defaultModel: "gone-model" });
		const connection = createConnectionStore();
		connection.report("fail");
		const m = await mountView(<ModelsSection />, { hash: "#/settings", api, prefs, connection });
		assert.match(text(m.host), /gone-model/);
		assert.match(text(m.host), /unavailable/);
		assert.equal(btn(m.host, /New-session default model/).disabled, true);
		assert.match(text(m.host), /Offline: settings can only be changed/);
	});
});

describe("settings keyboard", () => {
	it("rebinds an action with the next non-modifier key, keeps it on this device, and resets it", async () => {
		const store = new Map<string, string>();
		const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
		const actions = [
			{ id: "find", label: "Find", scope: "Global" as const, binding: "Mod+k" },
			{ id: "close", label: "Close dialog", scope: "Global" as const, binding: "Escape", displayOnly: true },
		];
		const m = await mountView(<KeyboardSection actions={actions} storage={storage} mac={false} touchOnly={false} />, { hash: "#/settings", api: {} });
		assert.match(text(m.host), /Ctrl\+K/);
		assert.match(text(m.host), /Fixed — part of this screen/);
		await click(btn(m.host, /Rebind Find/));
		assert.match(text(m.host), /Press keys…/);
		const press = (init: Record<string, unknown>) => act(async () => { const e = new (Ev())("keydown", { bubbles: true, cancelable: true }); Object.assign(e, init); window.dispatchEvent(e); await tick(); });
		await press({ key: "Shift", shiftKey: true, ctrlKey: false, metaKey: false, altKey: false });
		assert.match(text(m.host), /Press keys…/);
		await press({ key: "j", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
		assert.match(text(m.host), /Ctrl\+J/);
		assert.deepEqual(JSON.parse(store.get("wolfpack:keymap")!), { find: "Mod+j" });
		await click(btn(m.host, /Reset Find/));
		assert.match(text(m.host), /Ctrl\+K/);
		assert.equal(store.has("wolfpack:keymap") ? store.get("wolfpack:keymap") : "{}", "{}");
	});
});
