/** Seam: machineCard / restartPlan / restartSummary / logLines (src/core/pack/machine-card.ts): which rows, actions and wording a Machines card shows. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appCheckNote, appRestartLabel, logLines, machineCard, restartSummary, updateRunSummary, versionText } from "../../../src/core/pack/machine-card.ts";
import type { HealthLink } from "../../../src/systems/pack/model/pack-health-view.ts";
import type { HostCard } from "../../../src/systems/pack/model/pack-hosts.ts";

const link = (id: string, kind: HealthLink["kind"], over: Partial<HealthLink> = {}): HealthLink => ({
	id, kind, status: "ok", responseMs: 5, lagMs: 1, lastOkAt: null, lastCheckedAt: null, error: null, version: "0.1.20", uptimeS: 60, history: [], lastRestart: null, restartable: true, ...over,
});
const card = (over: Partial<HostCard> = {}): HostCard => ({ id: "my-hub", label: "my-hub", hubId: "my-hub", checked: true, console: false, facts: null, hub: null, workerds: [], wolves: [], inventory: [], ...over });

describe("machineCard", () => {
	it("names the four services and flags the one that is down with its log service", () => {
		const c = card({ commands: ["logs.fetch"], hub: link("hubd", "hubd"), workerds: [{ link: link("workerd", "workerd", { status: "down", error: "refused" }), wolves: [link("wolfd@ada", "wolfd")] }] });
		const v = machineCard(c, null);
		assert.equal(v.online, true);
		assert.deepEqual(v.services.map((s) => [s.label, s.down, s.logService]), [["Hub", false, undefined], ["Wolf runtime", false, undefined], ["Background service", true, "workerd"]]);
	});
	it("is offline when every link is down or its host asleep, and nothing is offered then", () => {
		const v = machineCard(card({ workerds: [{ link: link("workerd", "workerd", { status: "down", error: "host_offline" }), wolves: [] }] }), null);
		assert.equal(v.online, false);
		assert.deepEqual(v.services.map((s) => s.restart), [undefined]);
	});
	it("shows another machine's channel read-only, and the console's own as editable", () => {
		const inv = [{ machine: "my-hub", kind: "workerd" as const, id: "workerd", version: "0.1.20", channel: "main" as const, ageS: 3, latest: null }];
		assert.deepEqual(machineCard(card({ inventory: inv, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] }), null).channel, { value: "main", editable: false, note: "Change it from that machine's console" });
		assert.equal(machineCard(card({ console: true, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] }), "stable").channel.editable, true);
	});
});

describe("machineCard own card without a subscription file", () => {
	it("shows the default stable and manual, never unknown, while the subscription is unknown", () => {
		const c = card({ console: true, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] });
		const v = machineCard(c, null, { mode: "unknown" }).channel;
		assert.equal(v.value, "stable");
		assert.equal(v.mode, "manual");
		assert.equal(machineCard(c, "stable", { mode: "button" }).channel.mode, "manual");
		assert.equal(machineCard(c, "main", { mode: "auto" }).channel.mode, "auto");
		assert.equal(machineCard(c, "stable", { mode: "off" }).channel.mode, "off");
	});
});

describe("machineCard own card is never read-only", () => {
	it("stays editable while the subscription is pending, says so when the read failed, and leaves remote cards read-only", () => {
		const own = card({ console: true, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] });
		assert.deepEqual(machineCard(own, null).channel, { value: "stable", editable: true, mode: "manual" });
		assert.deepEqual(machineCard(own, null, { readFailed: true }).channel, { value: "stable", editable: true, note: "Couldn't read this machine's update settings", mode: "manual" });
		assert.equal(machineCard(card({ workerds: [{ link: link("workerd", "workerd"), wolves: [] }] }), null).channel.note, "Change it from that machine's console");
	});
});

describe("machineCard in the Mac app (single-Mac)", () => {
	it("shows the derived channel and mode as a read-only badge with the Settings note", () => {
		const own = card({ console: true, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] });
		assert.deepEqual(machineCard(own, null, { singleMac: true }).channel, { value: "stable", editable: false, note: "App updates are set in Settings → This device", mode: "manual" });
		assert.deepEqual(machineCard(own, "main", { mode: "auto", singleMac: true }).channel, { value: "main", editable: false, note: "App updates are set in Settings → This device", mode: "auto" });
	});
});

describe("machineCard wolves", () => {
	it("lists each wolf by name under the Wolf runtime summary, sorted, with its own status and version", () => {
		const inv = (id: string, version: string) => ({ machine: "my-hub", kind: "wolfd" as const, id, parent: "workerd", version, ageS: 3, latest: null });
		const c = card({
			commands: ["logs.fetch"],
			inventory: [inv("alpha", "0.1.21"), inv("howler", "0.1.20")],
			workerds: [{ link: link("workerd", "workerd"), wolves: [link("wolfd@alpha", "wolfd", { version: "0.1.21" }), link("wolfd@howler", "wolfd", { status: "down", error: "refused", version: "0.1.20" })] }],
		});
		const s = machineCard(c, null).services.find((x) => x.kind === "wolfd")!;
		assert.equal(s.count, 2);
		assert.equal(s.down, true);
		assert.equal(s.logService, "howler");
		assert.deepEqual(s.wolves, [
			{ name: "alpha", status: "ok", tone: "green", version: "0.1.21" },
			{ name: "howler", status: "down", tone: "red", version: "0.1.20" },
		]);
	});
});

describe("machineCard inventory states", () => {
	const wolfRow = (id: string, version?: string) => ({ machine: "my-hub", kind: "wolfd" as const, id, parent: "workerd", ...(version ? { version } : {}), ageS: 3, latest: null });
	const bare = (inventoryState?: HostCard["inventoryState"], inventory = [wolfRow("a"), wolfRow("b", "0.1.21")]) =>
		card({ inventory, ...(inventoryState ? { inventoryState } : {}), workerds: [{ link: link("workerd", "workerd", { version: null }), wolves: [] }] });
	it("shows the first reported version of a kind, not just the first row's", () => {
		const v = machineCard(bare("ok"), null);
		assert.equal(v.services.find((s) => s.kind === "wolfd")!.version, "0.1.21");
	});
	it("says why a version is missing when the inventory could not be read, and keeps 'version unknown' for rows that were read", () => {
		const none = bare("ok", []);
		assert.equal(machineCard(none, null).services[0]!.versionNote, undefined);
		assert.equal(machineCard(bare("unavailable", []), null).services[0]!.versionNote, "reports unavailable");
		assert.equal(machineCard(bare("signed-out", []), null).services[0]!.versionNote, "sign in on this device first");
		assert.deepEqual(machineCard(bare("unavailable", []), null).channel, { value: null, editable: false, note: "Change it from that machine's console", missing: "reports unavailable" });
	});
});

describe("machineCard single-Mac and versions", () => {
	const c = () => card({ console: true, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] });
	it("the Console row shows the snapshot's own version even when no channel is known (the single-Mac app never asks for one)", () => {
		const self = { machine: "mac", kind: "console" as const, id: "console", version: "0.4.0", channel: "main" as const, uptimeS: 61, lagMs: 29 };
		const v = machineCard(card({ console: true, self, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] }), null, { singleMac: true });
		assert.equal(v.services.find((s) => s.kind === "console")?.version, "0.4.0");
	});
	it("single-Mac this-Mac card carries the app update block, not the pack one", () => {
		assert.deepEqual(machineCard(c(), "stable", { singleMac: true }).update, { kind: "app", version: "0.1.20" });
		assert.deepEqual(machineCard(c(), "stable").update, { kind: "pack" });
		assert.equal(machineCard(card({ console: false, workerds: [{ link: link("workerd", "workerd"), wolves: [] }] }), null, { singleMac: true }).update, undefined);
	});
	it("a downloaded app update offers Restart to update", () => {
		assert.equal(appRestartLabel("0.3.5"), "Restart to update to v0.3.5");
		assert.equal(appRestartLabel(null), null);
	});
	it("the Check now result is one inline line: up to date, downloading, or the error", () => {
		assert.deepEqual(appCheckNote({ ok: true, note: "Downloading v0.4.1 in the background." }), { text: "Downloading v0.4.1 in the background.", tone: "ok" });
		assert.deepEqual(appCheckNote({ ok: true }), { text: "You're up to date.", tone: "ok" });
		assert.deepEqual(appCheckNote({ ok: false, error: "No update is published yet. Wolfpack 0.4.0 is the newest version." }), { text: "No update is published yet. Wolfpack 0.4.0 is the newest version.", tone: "error" });
		assert.deepEqual(appCheckNote({ ok: false }), { text: "Couldn't check for updates", tone: "error" });
	});
	it("an unknown version renders no version text", () => {
		assert.equal(versionText(null, undefined), "");
		assert.equal(versionText(null, "reports unavailable"), "reports unavailable");
		assert.equal(versionText("0.1.20", undefined), "v0.1.20");
	});
});

describe("machineCard log fetching", () => {
	const down = (over: Partial<HostCard> = {}) => card({ hub: link("hubd", "hubd", { status: "down", error: "refused" }), workerds: [{ link: link("workerd", "workerd", { status: "down", error: "refused" }), wolves: [] }], ...over });
	it("never asks a machine for logs unless it advertised logs.fetch", () => {
		assert.deepEqual(machineCard(down(), null).services.map((s) => s.logService), [undefined, undefined]);
		assert.deepEqual(machineCard(down({ commands: ["wolves.restart"] }), null).services.map((s) => s.logService), [undefined, undefined]);
		assert.deepEqual(machineCard(down({ commands: ["logs.fetch"] }), null).services.map((s) => s.logService), ["hubd", "workerd"]);
	});
	it("does not ask a Mac for the service logs it does not serve", () => {
		const v = machineCard(down({ commands: ["logs.fetch"], facts: { host: "Mac", services: [], stores: [], backups: "" } }), null);
		assert.deepEqual(v.services.map((s) => s.logService), [undefined, undefined]);
	});
	it("offers neither restart nor log fetch when the hub does not list the host", () => {
		const v = machineCard(down({ hubId: undefined, commands: ["logs.fetch", "workerd.restart"] }), null);
		assert.deepEqual(v.services.map((s) => [s.logService, s.restart]), [[undefined, undefined], [undefined, undefined]]);
	});
});

describe("machineCard restart, per down service from what the machine advertises", () => {
	const downWorkerd = (over: Partial<HostCard> = {}) => card({ hub: link("hubd", "hubd"), workerds: [{ link: link("workerd", "workerd", { status: "down", error: "refused" }), wolves: [link("wolfd@ada", "wolfd", { status: "down", error: "wolf_failed" })] }], ...over });
	it("offers each down service its own restart only when that command is advertised, and none on a running one", () => {
		const all = machineCard(downWorkerd({ commands: ["wolves.restart", "workerd.restart"] }), null);
		assert.deepEqual(all.services.map((s) => [s.kind, s.restart]), [["hubd", undefined], ["wolfd", "wolves.restart"], ["workerd", "workerd.restart"]]);
		const up = machineCard(card({ commands: ["wolves.restart", "workerd.restart"], workerds: [{ link: link("workerd", "workerd"), wolves: [link("wolfd@ada", "wolfd")] }] }), null);
		assert.deepEqual(up.services.map((s) => s.restart), [undefined, undefined]);
		const onlyWolves = machineCard(downWorkerd({ commands: ["wolves.restart"] }), null);
		assert.deepEqual(onlyWolves.services.map((s) => s.restart), [undefined, "wolves.restart", undefined]);
	});
	it("a Mac whose background service is down and not advertised gets the quit-and-reopen hint; any other machine the generic one", () => {
		const mac = machineCard(downWorkerd({ commands: ["wolves.restart"], facts: { host: "Mac", services: [], stores: [], backups: "" } }), null);
		assert.equal(mac.services.find((s) => s.kind === "workerd")!.hint, "Restart isn't available on the Mac app; quit and reopen it");
		const other = machineCard(downWorkerd({ commands: ["wolves.restart"] }), null);
		assert.equal(other.services.find((s) => s.kind === "workerd")!.hint, "This machine can't restart it from here");
	});
	it("an older hub that advertises nothing gets no restart on a non-Mac machine, only the no-restart hint", () => {
		const v = machineCard(downWorkerd({ commands: undefined }), null);
		assert.deepEqual(v.services.map((s) => s.restart), [undefined, undefined, undefined]);
		assert.equal(v.services.find((s) => s.kind === "workerd")!.hint, "This machine can't restart it from here");
	});
	it("a label of Mac alone decides nothing: with nothing advertised no restart is offered", () => {
		const v = machineCard(downWorkerd({ label: "Mac" }), null);
		assert.deepEqual(v.services.map((s) => s.restart), [undefined, undefined, undefined]);
	});
});

describe("restartSummary", () => {
	it("keeps the hub's 'could not confirm' words and falls back to the hint when the machine refuses", () => {
		assert.equal(restartSummary({ id: "c", ok: true, message: "restarted, but could not confirm" }, "hint"), "restarted, but could not confirm");
		assert.equal(restartSummary({ id: "d", ok: false, code: "not_sent_unsupported" }, "the hint"), "the hint");
		assert.equal(restartSummary({ id: "c", ok: false, code: "not_sent_offline" }, "hint"), "The machine is offline; nothing was sent");
		assert.equal(restartSummary({ id: "d", ok: true }, "hint"), "Restart sent");
	});
});

describe("logLines", () => {
	it("never shows a raw code: an unsupported or unknown service becomes a plain sentence", () => {
		for (const code of ["not_sent_unsupported", "unknown_service"]) {
			const { error } = logLines({ id: "c", ok: false, code });
			assert.equal(error, "This machine has no log for that service");
		}
		assert.equal(logLines({ id: "c", ok: false, code: "internal" }).error, "Could not fetch the log");
	});
	it("returns the lines exactly as sent, or the failure in words", () => {
		assert.deepEqual(logLines({ id: "c", ok: true, data: { lines: ["a  b", "token=abc"], truncated: false } }), { lines: ["a  b", "token=abc"], error: null });
		assert.deepEqual(logLines({ id: "c", ok: false, code: "timeout", message: "no answer" }), { lines: [], error: "no answer" });
	});
});

describe("machineCard remote update (work-wolfpack-NqEVJAU)", () => {
	const failed = { target: "pack" as const, host: "my-hub", component: "workerd", state: "failed" as const, current: "0.1.9", latest: "0.1.10", progress: null, lastCheck: null, channel: "stable" as const, auto: "on" as const, error: { code: "checksum", message: "The download did not match.", retryable: true } };
	const row = { machine: "my-hub", kind: "workerd" as const, id: "workerd", version: "0.1.9", channel: "stable" as const, ageS: 3, latest: "0.1.10", updateState: failed };
	const remote = (commands: string[]) => card({ commands, inventory: [row], workerds: [{ link: link("workerd", "workerd"), wolves: [] }] });
	it("carries the machine's own update state, whether it is behind, and whether it can run an update (update.run advertised)", () => {
		assert.deepEqual(machineCard(remote(["logs.fetch", "update.run"]), null).update, { kind: "pack", availableText: "workerd 0.1.10 is available", canRun: true, behind: true, hostState: failed });
		assert.deepEqual(machineCard(remote(["logs.fetch"]), null).update, { kind: "pack", availableText: "workerd 0.1.10 is available", behind: true, hostState: failed });
	});
	it("words the update.run answer: sent, unknown outcome, busy, offline", () => {
		assert.equal(updateRunSummary({ id: "c", ok: true }), "Update started");
		assert.equal(updateRunSummary({ id: "c", ok: false, code: "timeout" }), "Update sent; it may take a few minutes.");
		assert.equal(updateRunSummary({ id: "c", ok: false, code: "update_busy", message: "an update is already running" }), "An update is already running on that machine");
		assert.equal(updateRunSummary({ id: "c", ok: false, code: "not_sent_offline" }), "The machine is offline; nothing was sent");
	});
});
