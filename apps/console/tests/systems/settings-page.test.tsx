import { mountView, text, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { SettingsPage } = await import("../../src/systems/settings/views/index.tsx");
const { SystemsProvider } = await import("../../src/shared/shell/systems-context.tsx");
const { default: settings } = await import("../../src/systems/settings/index.ts");
const { PaneProvider } = await import("../../src/shared/panes/pane-context.tsx");
const { location } = await import("../helpers/mount-view.tsx");
const { defineSystem } = await import("../../src/shared/manifest.ts");

afterEach(unmountView);

const fake = (id: "memory" | "usage", title: string, body: string) =>
	defineSystem({
		id, label: id, required: false, routes: [], links: {}, nav: [],
		settings: [{ id: "main", title, order: 50, view: () => <p>{body}</p> }],
	});

const tabbed = (id: "memory" | "usage", tabs: { id: string; label: string; order: number }[]) =>
	defineSystem({
		id, label: id, required: false, routes: [], links: {}, nav: [],
		settingsTabs: tabs.map((t) => ({ ...t, view: ({ embedded }: { embedded?: boolean }) => <p>{t.id} view{embedded ? " embedded" : ""}</p> })),
	});
const mountTabs = (hash: string, hidden: ("memory" | "usage")[]) =>
	mountView(
		<SystemsProvider systems={[settings, tabbed("memory", [{ id: "pack", label: "Pack", order: 10 }, { id: "workspace", label: "Workspace", order: 40 }]), tabbed("usage", [{ id: "usage", label: "Usage", order: 30 }])]} hidden={hidden}>
			<SettingsPage />
		</SystemsProvider>,
		{ hash, api: {} },
	);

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

describe("settings tabs", () => {
	it("opens General when no tab is asked and keeps the tab order", async () => {
		const m = await mountTabs("#/settings", []);
		assert.deepEqual([...m.host.querySelectorAll('[role="tab"]')].map((t) => t.textContent), ["Pack", "Usage", "Workspace", "General"]);
		assert.match(text(m.host), /Appearance/);
	});
	it("shows the tab named in ?tab= embedded, and the workspace tab", async () => {
		assert.match(text((await mountTabs("#/settings?tab=usage", [])).host), /usage view embedded/);
		unmountView();
		assert.match(text((await mountTabs("#/settings?tab=workspace", [])).host), /workspace view embedded/);
	});
	it("hides the Usage tab and falls back to General when the system is off", async () => {
		const m = await mountTabs("#/settings?tab=usage", ["usage"]);
		assert.doesNotMatch(text(m.host.querySelector('[role="tablist"]')!), /Usage/);
		assert.match(text(m.host), /Appearance/);
	});
});

describe("settings tab click inside the pane layout", () => {
	it("opens the tab through the focused pane, not a whole-hash replace", async () => {
		const pushed: string[] = [];
		Object.assign(window, { history: { length: 1, state: null, pushState: (_s: unknown, _t: string, u: string) => { pushed.push(u); }, replaceState: () => {} } });
		const systems = [settings, tabbed("memory", [{ id: "pack", label: "Pack", order: 10 }]), tabbed("usage", [{ id: "usage", label: "Usage", order: 30 }])];
		const m = await mountView(
			<SystemsProvider systems={systems} hidden={[]}><PaneProvider systems={systems}><SettingsPage /></PaneProvider></SystemsProvider>,
			{ hash: "#/settings", api: {} },
		);
		const usage = [...m.host.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Usage") as HTMLElement;
		usage.click();
		assert.notEqual(location.hash, "#/settings?tab=usage");
		assert.equal(pushed.length > 0 || location.hash.startsWith("#/m"), true);
	});
});
