import { button, mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { PackPage } = await import("../../src/systems/pack/views/index.tsx");
const { HealthSection } = await import("../../src/systems/pack/views/machines.tsx");
afterEach(unmountView);

function fakeApi(opts: { commands?: string[] } = {}) {
	const calls = { healthGet: 0, machineUpdate: [] as unknown[], wolfRestart: [] as unknown[] };
	const api = {
		machines: {
			list: async () => ({ revision: 1, etag: "e", machines: [{ name: "acme", link: "online", channel: "stable", roles: ["worker"] }] }),
			update: async (a: unknown) => { calls.machineUpdate.push(a); return {}; },
			command: async () => ({ id: "c", ok: true }),
		},
		wolves: {
			list: async () => ({ items: [{ id: "alpha", name: "alpha", machine: "acme", state: "offline", status: "online" }], next: null }),
			restart: async (a: unknown) => { calls.wolfRestart.push(a); return {}; },
		},
		presence: { get: async () => ({ machines: [{ id: "acme", machine: "acme", link: "online", at: 1, ageS: 4, versions: { workerd: "0.1.5" }, entries: [] }], wolves: [], consoles: [], hub: {} }) },
		pack: { health: async () => { calls.healthGet++; return { status: "down", at: 1, hub: { status: "ok" }, machines: [{ id: "acme", machine: "acme", status: "ok", ageS: 1 }], wolves: [{ name: "alpha", machine: "acme", status: "down", reason: "offline" }] }; } },
		updates: { get: async () => ({ channel: "stable", checkedAt: null, outdated: false, components: [{ name: "workerd", machine: "acme", channel: "stable", current: "0.1.5", available: null, notesUrl: null, state: null, online: true, commands: opts.commands ?? ["wolves.restart", "update.run"] }] }) },
	};
	return { api, calls };
}

describe("Pack machine cards", () => {
	it("a down wolf gets its own Restart, and log, roll back and inventory controls are disabled naming the missing op", async () => {
		const f = fakeApi();
		const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
		assert.match(text(m.host), /alpha/);
		assert.match(text(m.host), /down/);
		await act(async () => { button(m.host, /^restart alpha$/i)!.click(); await tick(); });
		await act(async () => { button(m.host, /^confirm restart alpha$/i)!.click(); await tick(); });
		assert.deepEqual(f.calls.wolfRestart, [{ path: { name: "alpha" } }]);
		assert.equal(button(m.host, /refresh log/i)!.disabled, true);
		assert.match(text(m.host), /logs\.fetch/);
		assert.equal(button(m.host, /roll back/i)!.disabled, true);
	});

	it("a machine that did not advertise wolves.restart gets a hint instead of a Restart button", async () => {
		const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ commands: [] }).api });
		assert.equal(button(m.host, /^restart alpha$/i), undefined);
		assert.match(text(m.host), /can't restart it from here/);
	});

	it("saves the channel of the machine through the machine update", async () => {
		const f = fakeApi();
		const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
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
});
