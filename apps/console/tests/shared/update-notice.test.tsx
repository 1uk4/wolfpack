/** Seam: the sidebar update notice: failed/installing cards, Retry (update.run clearFailed) and the desktop app row (UP-01.1 to UP-01.4, UP-01.8, UP-01.9). */
import { mountView, text, tick, unmountView } from "../helpers/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const mem = new Map<string, string>();
Object.assign(window, { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k), clear: () => mem.clear() } });

const { UpdateNotice } = await import("../../src/shared/shell/update-notice.tsx");
const { AppBridgeContext } = await import("../../src/shared/shell/app-bridge.ts");

afterEach(() => { unmountView(); mem.clear(); });

type Row = { name: string; machine: string | null; channel: "stable"; current: string; available: string | null; notesUrl: null; state: string | null; online: boolean; commands: string[] };
const row = (o: Partial<Row>): Row => ({ name: "workerd", machine: "mac", channel: "stable", current: "0.1.0", available: null, notesUrl: null, state: null, online: true, commands: ["update.run"], ...o });
function api(rows: Row[]) {
	const sent: unknown[] = [];
	return { sent, api: {
		updates: { get: async () => ({ channel: "stable", checkedAt: null, outdated: true, components: rows }) },
		machines: { command: async (a: unknown) => { sent.push(a); return { ok: true, result: { ok: true } }; } },
	} };
}
const by = (host: Element, re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
const bridge = (seed: unknown, extra: object = {}) => ({ onUpdateStatus: () => () => undefined, getUpdateState: async () => seed, installUpdate: () => undefined, ...extra });
const withBridge = (b: unknown) => <AppBridgeContext.Provider value={b as never}><UpdateNotice /></AppBridgeContext.Provider>;

describe("update notice", () => {
	it("a failed machine shows Retry (not Update now) and Retry sends update.run with clearFailed", async () => {
		const h = api([row({ state: "failed", available: "0.2.0" })]);
		const { host } = await mountView(withBridge(null), { hash: "#/", api: h.api });
		assert.match(text(host), /mac: Update failed/);
		assert.equal(by(host, /Update now/), undefined);
		await act(async () => { by(host, /Retry/)!.click(); await tick(); });
		assert.deepEqual((h.sent[0] as { body: unknown }).body, { kind: "update.run", args: { component: "workerd", clearFailed: true } });
	});

	it("an installing machine shows the installing label", async () => {
		const { host } = await mountView(withBridge(null), { hash: "#/", api: api([row({ state: "installing" })]).api });
		assert.match(text(host), /mac: Installing…/);
	});

	it("the app row shows download percent, offers install when ready, and hides a quiet failure", async () => {
		const empty = api([]).api;
		const dl = await mountView(withBridge(bridge({ type: "progress", percent: 42 })), { hash: "#/", api: empty });
		assert.match(text(dl.host), /Downloading 42%/);
		unmountView();
		let installed = 0;
		const ready = await mountView(withBridge(bridge({ type: "downloaded", version: "0.4.2" }, { installUpdate: () => { installed++; } })), { hash: "#/", api: empty });
		await act(async () => { by(ready.host, /Update now/)!.click(); await tick(); });
		assert.equal(installed, 1);
		unmountView();
		const quiet = await mountView(withBridge(bridge({ type: "error", message: "net::ERR_INTERNET_DISCONNECTED", background: true })), { hash: "#/", api: empty });
		assert.equal(quiet.host.querySelector("[data-testid=app-update-row]"), null);
		unmountView();
		const loud = await mountView(withBridge(bridge({ type: "error", message: "boom" }, { checkForUpdates: async () => ({ ok: true }) })), { hash: "#/", api: empty });
		assert.ok(loud.host.querySelector("[data-testid=app-update-row]"));
		assert.ok(by(loud.host, /Retry/));
	});

	it("the app row heads with 'This app:' in remote mode", async () => {
		const { host } = await mountView(withBridge(bridge({ type: "progress", percent: 5 }, { remote: true })), { hash: "#/", api: api([]).api });
		assert.match(text(host), /This app: Downloading 5%/);
	});
});
