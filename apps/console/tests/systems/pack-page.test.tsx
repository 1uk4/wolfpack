import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const location = { hash: "#/pack", origin: "https://hub.example" };
Object.assign(globalThis, { window: Object.assign(dom.window, { location }), document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });

const { RuntimeContext } = await import("../../src/shared/app/app.tsx");
const { createConnectionStore } = await import("../../src/shared/app/connection.ts");
const { createSnapshotStore, memoryBackend } = await import("../../src/shared/app/snapshots.ts");
const { PackPage } = await import("../../src/systems/pack/views/index.tsx");

const tick = () => new Promise((r) => setTimeout(r, 15));
let root: Root | null = null;
afterEach(() => {
	if (root) act(() => root!.unmount());
	root = null;
});

const health = { status: "degraded", at: 1, hub: { status: "ok", version: "0.2.0" }, machines: [{ id: "acme", status: "degraded", reason: "slow" }], wolves: [{ name: "alpha", status: "ok" }] };
const defaultApi = () => ({
	machines: {
		list: async () => ({ revision: 3, etag: "e.3", machines: [{ name: "acme", link: "online", channel: "stable", roles: ["worker"] }] }),
		keys: async () => ({ keys: [{ name: "anthropic", set: true }, { name: "openai", set: false }] }),
		command: async () => ({ commandId: "c1" }),
	},
	wolves: {
		list: async () => ({ items: [{ id: "alpha", name: "alpha", machine: "acme", state: "online", status: "active" }, { id: "old", name: "old", machine: "acme", state: "offline", status: "retired" }], next: null }),
		restart: async () => ({}),
		retire: async () => ({}),
	},
	presence: { get: async () => ({ machines: [{ id: "acme", ageS: 4, versions: { workerd: "0.1.5" } }], wolves: [], consoles: [], hub: {} }) },
	pack: { health: async () => health },
	identity: {
		listTokens: async () => ({ items: [{ id: "t1", label: "Phone", kind: "browser", self: true, lastUsedAt: null }, { id: "t2", label: "Old laptop", kind: "browser", self: false, lastUsedAt: null }], next: null }),
		revokeToken: async () => { throw Object.assign(new Error("owner only"), { code: "forbidden" }); },
		mintPairingCode: async () => ({ code: "ab12", expiresAt: "2026-12-03T10:00:00Z" }),
	},
});

async function mount(hash: string, api = defaultApi(), connection = createConnectionStore()) {
	location.hash = hash;
	const snapshots = createSnapshotStore(memoryBackend());
	const runtime = { client: { api }, snapshots, connection } as never;
	const host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<RuntimeContext.Provider value={runtime}><PackPage /></RuntimeContext.Provider>);
		await tick();
	});
	return { host, snapshots, connection };
}
const button = (host: Element, text: RegExp) => [...host.querySelectorAll("button")].find((b) => text.test(b.textContent ?? ""));

describe("Pack page on a fake SDK client", () => {
	it("shows machines with link and version, then wolves without the retired ones, then health", async () => {
		const m = await mount("#/pack");
		assert.match(m.host.textContent ?? "", /acme/);
		assert.match(m.host.textContent ?? "", /online/);
		assert.match(m.host.textContent ?? "", /v0\.1\.5/);
		await act(async () => { root!.unmount(); });
		root = null;
		const w = await mount("#/pack?section=wolves");
		assert.match(w.host.textContent ?? "", /alpha/);
		assert.doesNotMatch(w.host.textContent ?? "", /old/);
		await act(async () => { root!.unmount(); });
		root = null;
		const h = await mount("#/pack?section=health");
		assert.match(h.host.textContent ?? "", /degraded/);
		assert.match(h.host.textContent ?? "", /machine · slow/);
	});

	it("lists the keys of the picked machine without values", async () => {
		const k = await mount("#/pack?section=keys&machine=acme");
		assert.match(k.host.textContent ?? "", /anthropic/);
		assert.match(k.host.textContent ?? "", /not set/);
	});

	it("mints a pairing code and shows the #/pair?code= link", async () => {
		const d = await mount("#/pack?section=devices");
		await act(async () => { button(d.host, /pair a new device/i)!.click(); await tick(); });
		assert.match(d.host.textContent ?? "", /https:\/\/hub\.example\/#\/pair\?code=ab12/);
	});

	it("shows the hub's refusal when a non-owner revokes a device", async () => {
		const d = await mount("#/pack?section=devices");
		await act(async () => { button(d.host, /^revoke$/i)!.click(); await tick(); });
		await act(async () => { button(d.host, /confirm revoke/i)!.click(); await tick(); });
		assert.match(d.host.textContent ?? "", /Only the owner can do that/);
	});

	it("serves a saved copy with its as-of time and disables writes while the hub is down", async () => {
		const first = await mount("#/pack?section=wolves");
		const saved = await first.snapshots.get("pack.view");
		assert.ok(saved, "the first load saved a snapshot");
		await act(async () => { root!.unmount(); });
		root = null;
		const api = defaultApi();
		api.machines.list = async () => { throw new TypeError("Failed to fetch"); };
		const connection = createConnectionStore();
		connection.report("fail");
		location.hash = "#/pack?section=wolves";
		const snapshots = first.snapshots;
		const host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(<RuntimeContext.Provider value={{ client: { api }, snapshots, connection } as never}><PackPage /></RuntimeContext.Provider>);
			await tick();
		});
		assert.match(host.textContent ?? "", /As of/);
		assert.match(host.textContent ?? "", /alpha/);
		assert.equal((button(host, /^\s*restart\s*$/i) as HTMLButtonElement).disabled, true);
	});

	it("shows an error with Retry when nothing was saved and the hub does not answer", async () => {
		const api = defaultApi();
		api.machines.list = async () => { throw new Error("hub down"); };
		const m = await mount("#/pack", api);
		assert.match(m.host.textContent ?? "", /hub down/);
		assert.ok(button(m.host, /retry/i));
	});
});
