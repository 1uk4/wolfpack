import { mountView, text, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { SettingsPage } = await import("../../src/systems/settings/views/index.tsx");
const { SystemsProvider } = await import("../../src/shared/shell/systems-context.tsx");
const { default: settings } = await import("../../src/systems/settings/index.ts");
const { defineSystem } = await import("../../src/shared/manifest.ts");

afterEach(unmountView);

const fake = (id: "memory" | "usage", title: string, body: string) =>
	defineSystem({
		id, label: id, required: false, routes: [], links: {}, nav: [],
		settings: [{ id: "main", title, order: 50, view: () => <p>{body}</p> }],
	});

const mount = (hash: string, hidden: ("memory" | "usage")[]) =>
	mountView(
		<SystemsProvider systems={[settings, fake("memory", "Memory options", "memory body"), fake("usage", "Usage options", "usage body")]} hidden={hidden}>
			<SettingsPage />
		</SystemsProvider>,
		{ hash, api: {} },
	);

describe("settings page sections", () => {
	it("lists the sections of enabled systems only and leaves out a hidden system's", async () => {
		const m = await mount("#/settings", ["usage"]);
		const nav = text(m.host.querySelector("nav")!);
		assert.match(nav, /Appearance/);
		assert.match(nav, /Models/);
		assert.match(nav, /Memory options/);
		assert.doesNotMatch(nav, /Usage options/);
	});

	it("opens the section named in ?section=<system>.<id>, with a back link on phone", async () => {
		const m = await mount("#/settings?section=memory.main", []);
		assert.match(text(m.host), /memory body/);
		assert.equal(m.host.querySelector('a[href="#/settings"]')?.textContent, "Settings");
		assert.equal(settings.links.section("memory.main"), "#/settings?section=memory.main");
	});

	it("does not open a hidden system's section from the address", async () => {
		const m = await mount("#/settings?section=usage.main", ["usage"]);
		assert.doesNotMatch(text(m.host), /usage body/);
	});
});
