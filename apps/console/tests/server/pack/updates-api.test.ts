import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { createUpdatesHandler } from "../../../src/server/pack/updates-api.ts";

const servers: Server[] = [];
after(() => {
	for (const s of servers) {
		s.closeAllConnections();
		s.close();
	}
});
async function serve(body: unknown): Promise<string> {
	const s = createServer((_req, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify(body));
	});
	servers.push(s);
	await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
	return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
/** A port nothing listens on: the hub is down. */
async function deadUrl(): Promise<string> {
	const s = createServer();
	await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
	const port = (s.address() as AddressInfo).port;
	await new Promise((r) => s.close(r));
	return `http://127.0.0.1:${port}`;
}
/** A subscription file that does not exist: the channel is stable whatever this machine follows (the handler reads WOLFPACK_SUBSCRIPTION_FILE, else ~/.wolfpack/release-channel.json). */
const NO_SUBSCRIPTION = { WOLFPACK_SUBSCRIPTION_FILE: join(tmpdir(), "no-such-release-channel.json") };
const entry = (c: string, v: string) => ({ version: v, tag: `${c}/v${v}`, sha: "bfb4b5c3", publishedAt: "2026-11-09T03:21:10Z", notesUrl: `https://github.com/1uk4/wolfpack/releases/tag/${c}/v${v}` });

describe("GET /api/updates", () => {
	it("with the hub down, still compares the console and workerd against the manifest and reports hubd as unknown", async () => {
		const manifestBase = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.18"), hubd: entry("hubd", "0.1.14"), workerd: entry("workerd", "0.1.5"), wolfd: entry("wolfd", "0.1.14") } });
		const workerd = await serve({ ok: true, service: "workerd", version: "0.1.4+abc1234" });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		try {
			const get = createUpdatesHandler({
				env: { ...NO_SUBSCRIPTION, WOLFPACK_AUTO_UPDATE_STATUS: join(tmpdir(), "no-such-status.json"), WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_HUB_URL: await deadUrl(), WOLFPACK_API_URL: workerd },
				consoleDir: dir,
				probeTimeoutMs: 1_000,
			});
			const body = await get();
			assert.equal(body.manifestError, undefined);
			assert.deepEqual(
				body.components.map((c) => [c.component, c.running, c.latest, c.outdated]),
				[
					["console", "0.1.18", "0.1.18", false],
					["hubd", null, "0.1.14", null],
					["workerd", "0.1.4+abc1234", "0.1.5", true],
					["wolfd", null, "0.1.14", null],
				],
			);
			assert.equal(body.outdated, true);
			const w = body.components.find((c) => c.component === "workerd");
			assert.equal(w?.notesUrl, "https://github.com/1uk4/wolfpack/releases/tag/workerd/v0.1.5");
			// test-change: the step is plain words now, no shell command (work-wolfpack-s0Tnbth)
			assert.equal(w?.updateStep, "Use Update now in Pack > Machines.");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("on a Mac with no WOLFPACK_HUB_URL / WOLFPACK_API_URL, reads hubd and workerd versions from the Mac's local services so Update can be offered", async () => {
		const manifestBase = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.18"), hubd: entry("hubd", "0.1.15"), workerd: entry("workerd", "0.1.5"), wolfd: entry("wolfd", "0.1.14") } });
		const hub = await serve({ ok: true, service: "hubd", version: "0.1.14" });
		const worker = await serve({ ok: true, service: "workerd", version: "0.1.5" });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		try {
			const get = createUpdatesHandler({
				platform: "darwin",
				env: { ...NO_SUBSCRIPTION, WOLFPACK_HOME: dir, WOLFPACK_AUTO_UPDATE_STATUS: join(tmpdir(), "no-such-status.json"), WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_HEALTH_HUB_URL: hub, WOLFPACK_HEALTH_WORKERDS: `workerd=${worker}` },
				consoleDir: dir,
				probeTimeoutMs: 1_000,
			});
			const body = await get();
			assert.deepEqual(body.components.map((c) => [c.component, c.running, c.outdated]), [["console", "0.1.18", false], ["hubd", "0.1.14", true], ["workerd", "0.1.5", false], ["wolfd", null, null]]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("compares against the subscribed channel's manifest: on main a -main.N prerelease is newer than the running one, on stable the stable manifest is used", async () => {
		const stable = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { workerd: entry("workerd", "0.1.5") } });
		const main = await serve({ schema: 1, channel: "main", sha: "abc", ref: "wolf/howler", generatedAt: "2026-11-09T03:30:00Z", components: { workerd: entry("workerd", "0.1.6-main.2") } });
		const workerd = await serve({ ok: true, service: "workerd", version: "0.1.6-main.1+abc1234" });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		const sub = join(dir, "subscription.json");
		const env = { WOLFPACK_UPDATE_MANIFEST_URL: `${stable}/stable.json`, WOLFPACK_UPDATE_MAIN_MANIFEST_URL: `${main}/main.json`, WOLFPACK_API_URL: workerd, WOLFPACK_SUBSCRIPTION_FILE: sub };
		try {
			const get = createUpdatesHandler({ env, consoleDir: dir });
			const row = async () => (await get()).components.find((c) => c.component === "workerd");
			assert.deepEqual([(await row())?.latest, (await row())?.outdated], ["0.1.5", false]); // no file: stable
			writeFileSync(sub, JSON.stringify({ schema: 1, channel: "main", mode: "button" }));
			assert.deepEqual([(await row())?.latest, (await row())?.outdated], ["0.1.6-main.2", true]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("with no workerd to probe (local mode), takes the running workerd version from the host's status file so a behind Mac is outdated", async () => {
		const main = await serve({ schema: 1, channel: "main", sha: "abc", ref: "wolf/howler", generatedAt: "2026-11-26T03:30:00Z", components: { workerd: entry("workerd", "0.1.16-main.4") } });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		const sub = join(dir, "subscription.json");
		const status = join(dir, "status.json");
		writeFileSync(sub, JSON.stringify({ schema: 1, channel: "main", mode: "button" }));
		writeFileSync(status, JSON.stringify({ host: "Example-MacBook-Pro", enabled: false, lastCheck: new Date().toISOString(), disabledReason: "mode is button: the timer installs nothing", units: { stack: { component: "workerd", current: "0.1.16-main.3", target: "0.1.16-main.3", state: "disabled" } } }));
		try {
			const get = createUpdatesHandler({ env: { WOLFPACK_UPDATE_MAIN_MANIFEST_URL: `${main}/main.json`, WOLFPACK_SUBSCRIPTION_FILE: sub, WOLFPACK_AUTO_UPDATE_STATUS: status }, consoleDir: dir });
			const w = (await get()).components.find((c) => c.component === "workerd");
			assert.deepEqual([w?.running, w?.latest, w?.outdated], ["0.1.16-main.3", "0.1.16-main.4", true]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("on a Mac the status file sits under WOLFPACK_HOME, and only workerd borrows its version from it (wolfd stays unknown)", async () => {
		const main = await serve({ schema: 1, channel: "main", sha: "abc", ref: "wolf/howler", generatedAt: "2026-11-26T03:30:00Z", components: { workerd: entry("workerd", "0.1.16-main.4"), wolfd: entry("wolfd", "0.1.16-main.4") } });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		const sub = join(dir, "subscription.json");
		writeFileSync(sub, JSON.stringify({ schema: 1, channel: "main", mode: "button" }));
		mkdirSync(join(dir, "auto-update"));
		const unit = (component: string) => ({ component, current: "0.1.16-main.2", target: "0.1.16-main.2", state: "idle" });
		writeFileSync(join(dir, "auto-update/status.json"), JSON.stringify({ host: "mac", enabled: false, lastCheck: new Date().toISOString(), units: { stack: unit("workerd"), wolfd: unit("wolfd") } }));
		try {
			const get = createUpdatesHandler({ platform: "darwin", env: { WOLFPACK_UPDATE_MAIN_MANIFEST_URL: `${main}/main.json`, WOLFPACK_SUBSCRIPTION_FILE: sub, WOLFPACK_HOME: dir, WOLFPACK_HUB_URL: await deadUrl(), WOLFPACK_API_URL: await deadUrl() }, consoleDir: dir });
			const rows = (await get()).components;
			assert.equal(rows.find((c) => c.component === "workerd")?.running, "0.1.16-main.2");
			assert.equal(rows.find((c) => c.component === "wolfd")?.running ?? null, null);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("shows the host's auto-update status file per component: failed with its code, updating, updated, idle, and disabled by the kill switch", async () => {
		const manifestBase = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.19"), hubd: entry("hubd", "0.1.15"), workerd: entry("workerd", "0.1.6"), wolfd: entry("wolfd", "0.1.15") } });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		// The file scripts/auto-update.mjs writes on my-hub (schema 1).
		const unit = (component: string, current: string, target: string, state: string, extra = {}) => ({ component, current, target, state, ...extra });
		const status = {
			schema: 1,
			host: "my-hub",
			enabled: true,
			lastCheck: "2026-11-09T04:00:00.000Z",
			result: "failed",
			units: {
				hubd: unit("hubd", "0.1.15", "0.1.15", "updated", { finishedAt: "2026-11-09T03:58:00.000Z" }),
				workerd: unit("workerd", "0.1.6", "0.1.6", "updated"),
				"workerd-wolves": unit("workerd", "0.1.5", "0.1.6", "failed", { code: "unhealthy", message: "/healthz on 127.0.0.1:7143: ECONNREFUSED" }),
				"wolfd@my-host-2": unit("wolfd", "0.1.14", "0.1.15", "updating", { startedAt: "2026-11-09T03:59:00.000Z" }),
				console: unit("console", "0.1.18", "0.1.19", "idle"),
			},
		};
		const statusFile = join(dir, "status.json");
		writeFileSync(statusFile, JSON.stringify(status));
		try {
			const now = () => Date.parse("2026-11-09T04:05:00.000Z"); // 5 min after lastCheck: fresh, so no `stale`
			const get = createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_AUTO_UPDATE_STATUS: statusFile }, consoleDir: dir, now });
			const by = Object.fromEntries((await get()).components.map((c) => [c.component, c.updateStatus]));
			assert.deepEqual(by.hubd, { state: "updated", host: "my-hub", lastCheck: "2026-11-09T04:00:00.000Z", at: "2026-11-09T03:58:00.000Z" });
			assert.deepEqual(by.workerd, { state: "failed", host: "my-hub", lastCheck: "2026-11-09T04:00:00.000Z", unit: "workerd-wolves", code: "unhealthy", message: "/healthz on 127.0.0.1:7143: ECONNREFUSED" });
			assert.deepEqual(by.wolfd, { state: "updating", host: "my-hub", lastCheck: "2026-11-09T04:00:00.000Z", unit: "wolfd@my-host-2", at: "2026-11-09T03:59:00.000Z" });
			assert.deepEqual(by.console, { state: "idle", host: "my-hub", lastCheck: "2026-11-09T04:00:00.000Z" });
			const steps = Object.fromEntries((await get()).components.map((c) => [c.component, c.updateStep]));
			assert.equal(steps.workerd, "Update failed: The update installed but the service did not start healthy, so it was left as it is.");
			assert.equal(steps.wolfd, "Updating wolfd@my-host-2 on my-hub now.");

			writeFileSync(statusFile, JSON.stringify({ ...status, enabled: true, result: "disabled", disabledReason: "kill switch: /var/lib/wolfpack-auto-update/auto-update.disabled exists", units: { ...status.units, console: unit("console", "0.1.18", "0.1.19", "disabled") } }));
			const again = await createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_AUTO_UPDATE_STATUS: statusFile }, consoleDir: dir, now })();
			assert.deepEqual(
				again.components.find((c) => c.component === "console")?.updateStatus,
				{ state: "disabled", host: "my-hub", lastCheck: "2026-11-09T04:00:00.000Z", message: "kill switch: /var/lib/wolfpack-auto-update/auto-update.disabled exists" },
			);
			// No path, flag or shell command in any step the UI could show.
			assert.equal(again.components.find((c) => c.component === "console")?.updateStep, "Auto-updates are paused on my-hub. Use Update now in Pack > Machines.");
			for (const c of [...(await get()).components, ...again.components]) assert.doesNotMatch(c.updateStep, /--clear-failed|runtime:update|RUNBOOK|deploy\/|\/var\//);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("marks the host updater stale when its last check is older than two 30-minute timer intervals; a recent check is not stale and no status file means no updater status", async () => {
		const manifestBase = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.18") } });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		const statusFile = join(dir, "status.json");
		const write = (lastCheck: string) =>
			writeFileSync(statusFile, JSON.stringify({ schema: 1, host: "my-hub", enabled: true, lastCheck, result: "ok", units: { console: { component: "console", current: "0.1.18", target: "0.1.18", state: "idle" } } }));
		const now = () => Date.parse("2026-11-09T12:00:00.000Z");
		const consoleStatus = async (file: string) =>
			(await createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_AUTO_UPDATE_STATUS: file }, consoleDir: dir, now })()).components.find((c) => c.component === "console")?.updateStatus;
		try {
			write("2026-11-09T09:00:00.000Z"); // 3 h: the timer has missed 6 runs
			assert.deepEqual(await consoleStatus(statusFile), { state: "idle", host: "my-hub", lastCheck: "2026-11-09T09:00:00.000Z", stale: true });
			write("2026-11-09T11:35:00.000Z"); // 25 min: within one interval
			assert.deepEqual(await consoleStatus(statusFile), { state: "idle", host: "my-hub", lastCheck: "2026-11-09T11:35:00.000Z" });
			assert.equal(await consoleStatus(join(dir, "missing.json")), undefined);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a host with auto-update switched off (enabled:false) is manual, not stale, however old its last check", async () => {
		const manifestBase = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.18") } });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		const statusFile = join(dir, "status.json");
		writeFileSync(statusFile, JSON.stringify({ schema: 1, host: "alpha", enabled: false, lastCheck: "2026-11-01T09:00:00.000Z", result: "ok", units: { console: { component: "console", current: "0.1.18", target: "0.1.18", state: "idle" } } }));
		try {
			const body = await createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_AUTO_UPDATE_STATUS: statusFile }, consoleDir: dir, now: () => Date.parse("2026-11-09T12:00:00.000Z") })();
			assert.deepEqual(body.components[0]?.updateStatus, { state: "idle", host: "alpha", lastCheck: "2026-11-01T09:00:00.000Z", manual: true });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("a timer-off host (mode button, so the status carries enabled:false and a reason) reads as Manual updates: no stale, no 'updates itself'; a kill switch stays a pause", async () => {
		const manifestBase = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.19") } });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		const statusFile = join(dir, "status.json");
		const write = (state: string, disabledReason: string) =>
			writeFileSync(statusFile, JSON.stringify({ schema: 1, host: "my-hub", enabled: false, disabledReason, lastCheck: "2026-11-09T09:00:00.000Z", result: "disabled", units: { console: { component: "console", current: "0.1.18", target: null, state } } }));
		const row = async () => (await createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_AUTO_UPDATE_STATUS: statusFile }, consoleDir: dir, now: () => Date.parse("2026-11-09T12:00:00.000Z") })()).components[0]!;
		try {
			write("disabled", "mode is button: the timer installs nothing");
			let c = await row();
			assert.equal(c.updateStatus?.manual, true);
			assert.equal(c.updateStatus?.stale, undefined);
			assert.equal(c.outdated, true);
			assert.match(c.updateStep, /^Manual updates on my-hub/);
			assert.doesNotMatch(c.updateStep, /updates itself/);
			write("updated", "mode is button: the timer installs nothing");
			c = await row();
			assert.doesNotMatch(c.updateStep, /updates itself/);
			write("disabled", "kill switch: /var/lib/wolfpack-auto-update/auto-update.disabled exists");
			c = await row();
			assert.equal(c.updateStatus?.manual, undefined);
			assert.equal(c.updateStatus?.stale, true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("each component also carries the shared updateState: a failed unit has a plain error, an old check makes auto stale", async () => {
		const manifestBase = await serve({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.19") } });
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		const statusFile = join(dir, "status.json");
		const write = (lastCheck: string, state: string, extra: object = {}) =>
			writeFileSync(statusFile, JSON.stringify({ schema: 1, host: "my-hub", enabled: true, lastCheck, result: "ok", units: { console: { component: "console", current: "0.1.18", target: "0.1.19", state, ...extra } } }));
		const row = async () => (await createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: `${manifestBase}/stable.json`, WOLFPACK_AUTO_UPDATE_STATUS: statusFile }, consoleDir: dir, now: () => Date.parse("2026-11-09T12:00:00.000Z") })()).components[0]!;
		try {
			write("2026-11-09T11:55:00.000Z", "failed", { code: "checksum" });
			assert.deepEqual((await row()).updateState, {
				target: "pack", host: "my-hub", component: "console", state: "failed", current: "0.1.18", latest: "0.1.19", progress: null, lastCheck: "2026-11-09T11:55:00.000Z", channel: "stable", auto: "on",
				error: { code: "checksum", message: "The downloaded update did not match its checksum, so it was not installed. Try again later.", retryable: true },
			});
			write("2026-11-09T09:00:00.000Z", "idle");
			assert.deepEqual([(await row()).updateState?.state, (await row()).updateState?.auto], ["stale", "stale"]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("refresh re-reads the manifest at once; without it the cached manifest is served", async () => {
		let hits = 0;
		const s = createServer((_req, res) => {
			hits += 1;
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ schema: 1, generatedAt: "2026-11-09T03:30:00Z", components: { console: entry("console", "0.1.18") } }));
		});
		servers.push(s);
		await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
		const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/stable.json`;
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.18\n");
		try {
			const get = createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: url }, consoleDir: dir });
			await get();
			await get();
			assert.equal(hits, 1);
			await get({ refresh: true });
			assert.equal(hits, 2);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("with the manifest unreachable, answers with the running versions, nothing outdated, and the reason", async () => {
		const dir = mkdtempSync(join(tmpdir(), "console-ver-"));
		writeFileSync(join(dir, "VERSION"), "0.1.17\n");
		try {
			const body = await createUpdatesHandler({ env: { ...NO_SUBSCRIPTION, WOLFPACK_UPDATE_MANIFEST_URL: `${await deadUrl()}/stable.json` }, consoleDir: dir })();
			assert.equal(body.outdated, false);
			const { updateStep: _step, ...row } = body.components[0] ?? {};
			assert.deepEqual(row, { component: "console", running: "0.1.17", latest: null, outdated: null, notesUrl: null });
			assert.equal(body.manifestError, "ECONNREFUSED");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
