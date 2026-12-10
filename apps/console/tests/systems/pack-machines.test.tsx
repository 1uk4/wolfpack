import { button, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { PackPage } = await import("../../src/systems/pack/views/index.tsx");
const { HealthSection } = await import("../../src/systems/pack/views/machines.tsx");
const { MachinesSection } = await import("../../src/systems/pack/views/sections.tsx");
afterEach(unmountView);

function fakeApi(opts: { commands?: string[]; state?: string | null; available?: string | null } = {}) {
	const calls = { updatesGet: 0, commands: [] as unknown[], healthGet: 0, machineUpdate: [] as unknown[], wolfRestart: [] as unknown[] };
	const api = {
		machines: {
			list: async () => ({ revision: 1, etag: "e", machines: [{ name: "acme", link: "online", channel: "stable", roles: ["worker", "hub"] }] }),
			update: async (a: unknown) => { calls.machineUpdate.push(a); return {}; },
			command: async (a: unknown) => { calls.commands.push(a); return { id: "c", ok: true }; },
		},
		wolves: {
			list: async () => ({ items: [{ id: "alpha", name: "alpha", machine: "acme", state: "offline", status: "online" }], next: null }),
			restart: async (a: unknown) => { calls.wolfRestart.push(a); return {}; },
		},
		presence: { get: async () => ({ machines: [{ id: "acme", machine: "acme", link: "online", at: 1, ageS: 4, versions: { workerd: "0.1.5" }, entries: [] }], wolves: [], consoles: [], hub: {} }) },
		pack: { health: async () => { calls.healthGet++; return { status: "down", at: 1, hub: { status: "ok" }, machines: [{ id: "acme", machine: "acme", status: "ok", ageS: 1 }], wolves: [{ name: "alpha", machine: "acme", status: "down", reason: "offline" }] }; } },
		updates: { get: async () => { calls.updatesGet++; return ({ channel: "stable", checkedAt: null, outdated: false, components: [{ name: "workerd", machine: "acme", channel: "stable", current: "0.1.5", available: opts.available ?? null, notesUrl: null, state: opts.state ?? null, online: true, commands: opts.commands ?? ["wolves.restart", "update.run"] }] }); } },
	};
	return { api, calls };
}

/** A machine card is folded until its header is opened. */
async function openAcme(host: HTMLElement): Promise<void> {
	await act(async () => { host.querySelector<HTMLButtonElement>("button[aria-label='Open acme']")!.click(); await tick(); });
}

describe("Pack machine cards", () => {
	it("a down wolf gets its own Restart, confirmed before it sends the command", async () => {
		const f = fakeApi();
		const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
		await openAcme(m.host);
		assert.match(text(m.host), /alpha/);
		assert.match(text(m.host), /down/);
		await act(async () => { button(m.host, /^restart alpha$/i)!.click(); await tick(); });
		await act(async () => { button(m.host, /^confirm restart alpha$/i)!.click(); await tick(); });
		assert.deepEqual(f.calls.wolfRestart, [{ path: { name: "alpha" } }]);
	});

	it("a machine that did not advertise wolves.restart gets a hint instead of a Restart button", async () => {
		const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ commands: [] }).api });
		await openAcme(m.host);
		assert.equal(button(m.host, /^restart alpha$/i), undefined);
		assert.match(text(m.host), /can't restart it from here/);
	});

	it("saves the channel of the machine through the machine update", async () => {
		const f = fakeApi();
		const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
		await openAcme(m.host);
		const select = m.host.querySelector("select[aria-label='Update channel for acme']") as HTMLSelectElement;
		await act(async () => { Object.defineProperty(select, "value", { value: "main", configurable: true }); select.dispatchEvent(new window.Event("change", { bubbles: true })); await tick(); });
		assert.deepEqual(f.calls.machineUpdate, [{ path: { id: "acme" }, body: { channel: "main" } }]);
	});

	it("the Health section reads the health again on its refresh interval", async () => {
		const f = fakeApi();
		await mountView(<HealthSection pollMs={20} />, { hash: "#/pack?section=health", api: f.api });
		await act(async () => { await tick(120); });
		assert.ok(f.calls.healthGet >= 3);
	});

	it("Check now reads the update manifest again and reports from the fresh answer", async () => {
		const f = fakeApi();
		const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
		await openAcme(m.host);
		const before = f.calls.updatesGet;
		await act(async () => { button(m.host, /^check now$/i)!.click(); await tick(); });
		assert.ok(f.calls.updatesGet > before);
		assert.match(text(m.host), /already up to date/i);
	});

	it("a failed update on a machine offers Retry, which sends update.run with clearFailed", async () => {
		const f = fakeApi({ state: "failed", available: "0.1.6" });
		const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
		await openAcme(m.host);
		await act(async () => { button(m.host, /^retry$/i)!.click(); await tick(); });
		await act(async () => { button(m.host, /^confirm retry$/i)?.click(); await tick(); });
		assert.deepEqual(f.calls.commands, [{ path: { id: "acme" }, body: { kind: "update.run", args: { component: "workerd", clearFailed: true } } }]);
	});

	it("lists the Hub row as running on the machine card", async () => {
		const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi().api });
		await openAcme(m.host);
		assert.match(text(m.host), /Hub\s*running/);
	});

	it("the Mac app block checks for updates through the desktop bridge and shows its answer", async () => {
		let asked = 0;
		(window as unknown as { wolfpack: unknown }).wolfpack = { platform: "darwin", checkForUpdates: async () => { asked++; return { ok: true, note: "Wolfpack is current." }; } };
		try {
			const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi().api });
			assert.match(text(m.host), /Updates install by themselves/);
			await act(async () => { m.host.querySelector<HTMLButtonElement>("[data-testid='machine-app-check']")!.click(); await tick(); });
			assert.equal(asked, 1);
			assert.match(text(m.host), /Wolfpack is current\./);
		} finally { delete (window as unknown as { wolfpack?: unknown }).wolfpack; }
	});

	it("reads the updates again on a short interval while a machine is installing", async () => {
		const f = fakeApi({ state: "installing" });
		await mountView(<MachinesSection updatePollMs={20} />, { hash: "#/pack", api: f.api });
		await act(async () => { await tick(150); });
		assert.ok(f.calls.updatesGet >= 3);
	});
});
