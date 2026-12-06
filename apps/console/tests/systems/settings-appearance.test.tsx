import { createConnectionStore, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, describe, it } from "node:test";

const { AppearanceSection } = await import("../../src/systems/settings/views/appearance.tsx");
const { AppearanceApplier } = await import("../../src/systems/settings/views/appearance-applier.tsx");

afterEach(() => { unmountView(); delete document.documentElement.dataset.motion; delete document.documentElement.dataset.theme; document.documentElement.style.removeProperty("--wp-prose-size"); });

/** A fake `client.prefs` holding one console.settings object; `writes` records every PUT. */
function fakePrefs(initial: Record<string, unknown>) {
	const state = { value: initial as unknown, writes: [] as unknown[] };
	return {
		state,
		read: async () => ({ value: state.value, cached: false, asOf: "" }),
		write: async (_key: string, v: unknown) => { state.writes.push(structuredClone(v)); state.value = v; },
	};
}

const Ev = () => (globalThis.window as unknown as { Event: typeof Event }).Event;
const row = (host: Element, label: string) => [...host.querySelectorAll("[data-row]")].find((r) => r.getAttribute("data-row") === label) as Element;
async function pick(el: Element, value: string) {
	await act(async () => { for (const o of [...el.querySelectorAll("option")]) { if (o.getAttribute("value") === value) o.setAttribute("selected", ""); else o.removeAttribute("selected"); } el.dispatchEvent(new (Ev())("change", { bubbles: true })); await tick(); });
}
async function typeInto(el: HTMLInputElement, value: string) {
	await act(async () => { el.value = value; el.dispatchEvent(new (Ev())("focusout", { bubbles: true })); await tick(); });
}

describe("settings appearance", () => {
	it("stays dark when the device is light and the stored mode is system", async () => {
		const real = window.matchMedia;
		(window as unknown as Record<string, unknown>).matchMedia = (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
		try {
			await mountView(<AppearanceApplier />, { hash: "#/settings", api: {}, prefs: fakePrefs({ appearance: { mode: "system" } }) });
			assert.equal(document.documentElement.dataset.theme, "dark");
		} finally {
			(window as unknown as Record<string, unknown>).matchMedia = real;
		}
	});

	it("sets data-motion on the root: on by default, off once the Motion switch is turned off", async () => {
		const prefs = fakePrefs({});
		const m = await mountView(<><AppearanceApplier /><AppearanceSection /></>, { hash: "#/settings", api: {}, prefs });
		assert.equal(document.documentElement.dataset.motion, "on");
		const sw = row(m.host, "Motion").querySelector('[role="switch"]') as HTMLElement;
		assert.equal(sw.getAttribute("aria-checked"), "true");
		assert.match(text(row(m.host, "Motion")), /Animations on/);
		await act(async () => { sw.click(); await tick(); });
		assert.equal((prefs.state.writes.at(-1) as { appearance: { motion: boolean } }).appearance.motion, false);
		assert.equal(document.documentElement.dataset.motion, "off");
	});

	it("shows Mode as a disabled Dark-only select marked Coming soon (test-change: light mode is not built, 0114)", async () => {
		const m = await mountView(<AppearanceSection />, { hash: "#/settings", api: {}, prefs: fakePrefs({}) });
		const sel = row(m.host, "Mode").querySelector("select") as HTMLSelectElement;
		assert.equal(sel.disabled, true);
		assert.deepEqual([...sel.querySelectorAll("option")].map((o) => o.textContent), ["Dark"]);
		assert.match(text(row(m.host, "Mode")), /Coming soon/);
	});

	it("shows the clamped value the save produced and writes nothing for a bad number or colour", async () => {
		const prefs = fakePrefs({});
		const m = await mountView(<AppearanceSection />, { hash: "#/settings", api: {}, prefs });
		const size = row(m.host, "Reading font size").querySelector("input") as HTMLInputElement;
		await typeInto(size, "40");
		assert.equal((prefs.state.writes.at(-1) as { appearance: { proseFontSize: number } }).appearance.proseFontSize, 24);
		assert.equal((row(m.host, "Reading font size").querySelector("input") as HTMLInputElement).value, "24");
		const before = prefs.state.writes.length;
		await typeInto(size, "big");
		await typeInto(row(m.host, "Background").querySelector("input") as HTMLInputElement, "red");
		assert.equal(prefs.state.writes.length, before);
		assert.match(text(row(m.host, "Background")), /must be a #hex colour/);
	});

	it("is read-only with a note while the hub is offline", async () => {
		const connection = createConnectionStore();
		connection.report("fail");
		const prefs = fakePrefs({});
		const m = await mountView(<AppearanceSection />, { hash: "#/settings", api: {}, prefs, connection });
		assert.match(text(m.host), /Offline: settings can only be changed when the hub is reachable\./);
		assert.equal((row(m.host, "Mode").querySelector("select") as HTMLSelectElement).disabled, true);
		assert.equal((row(m.host, "Reading font size").querySelector("input") as HTMLInputElement).disabled, true);
	});

	it("applies the stored appearance at boot and clears a variable a later save omits", async () => {
		const prefs = fakePrefs({ appearance: { mode: "light", proseFontSize: 20 } });
		const m = await mountView(<><AppearanceApplier /><AppearanceSection /></>, { hash: "#/settings", api: {}, prefs });
		assert.equal(document.documentElement.dataset.theme, "dark"); // a stored "light" is ignored until light mode ships (decision 0114)
		assert.equal(document.documentElement.style.getPropertyValue("--wp-prose-size"), "20px");
		await typeInto(row(m.host, "Reading font size").querySelector("input") as HTMLInputElement, "");
		assert.equal(document.documentElement.style.getPropertyValue("--wp-prose-size"), "");
	});
});
