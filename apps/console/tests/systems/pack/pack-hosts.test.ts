/** The health modal's per-host cards (work-wolfpack-w7RPvtd) at their seam: groupByHost over a snapshot. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupByHost, type HostCard } from "../../../src/systems/pack/model/pack-hosts.ts";
import { packMap } from "../../../src/systems/pack/model/pack-map.ts";
import type { HealthLink, HealthSnapshotView } from "../../../src/systems/pack/model/pack-health-view.ts";

const link = (id: string, host: string, over: Partial<HealthLink> = {}): HealthLink => ({
	id,
	kind: id === "hubd" ? "hubd" : id.startsWith("wolfd@") ? "wolfd" : id.startsWith("hub-link@") ? "hublink" : "workerd",
	status: "ok",
	responseMs: 9,
	lagMs: 2,
	lastOkAt: null,
	lastCheckedAt: null,
	error: null,
	version: null,
	uptimeS: null,
	history: [],
	lastRestart: null,
	restartable: true,
	host,
	...over,
});

/** What a card holds, by id: enough to read the layout at a glance. */
const shape = (cards: HostCard[]) =>
	cards.map((c) => ({
		id: c.id,
		label: c.label,
		checked: c.checked,
		console: c.console,
		facts: c.facts?.host ?? null,
		hub: c.hub?.id ?? null,
		workerds: c.workerds.map((w) => [w.link.id, w.wolves.map((x) => x.id)]),
		wolves: c.wolves.map((x) => x.id),
	}));

describe("pack map hub host", () => {
	it("names the hub host from WOLFPACK_PACK_HUB_HOST at call time, trimmed, else my-hub", () => {
		assert.equal(packMap({}).find((h) => h.services.some((s) => s.name === "hubd"))?.host, "my-hub");
		assert.equal(packMap({ WOLFPACK_PACK_HUB_HOST: "  hub-9 " }).find((h) => h.services.some((s) => s.name === "hubd"))?.host, "hub-9");
	});
});

describe("inventory rows land on the right card", () => {
	it("puts the Mac's reports (machine example-macbook-pro, workerd id mac-howler) on the card its hub link is on, and carries the inventory state", () => {
		const row = (kind: "workerd" | "wolfd", id: string, parent?: string) => ({ machine: "Example-MacBook-Pro.local", kind, id, ...(parent ? { parent } : {}), version: "0.1.20", ageS: 2, latest: null });
		const snap: HealthSnapshotView = {
			checkedAt: null,
			intervalMs: 5000,
			hosts: [{ id: "my-hub", label: "my-hub", isThisConsole: true }, { id: "example-macbook-pro", label: "Mac", isThisConsole: false }],
			links: [link("hub-link@mac-howler", "example-macbook-pro")],
			inventory: { state: "ok", stale: false, hubMachine: "my-hub", rows: [row("workerd", "mac-howler"), row("wolfd", "luka", "mac-howler")] },
		};
		const mac = groupByHost(snap).find((c) => c.id === "example-macbook-pro")!;
		assert.deepEqual(mac.inventory.map((r) => r.id), ["mac-howler", "luka"]);
		assert.equal(mac.inventoryState, "ok");
		assert.equal(groupByHost({ ...snap, inventory: { state: "signed-out", stale: false, hubMachine: null, rows: [] } }).find((c) => c.id === "example-macbook-pro")!.inventoryState, "signed-out");
	});
});

describe("pack health by host", () => {
	it("on my-hub puts the hub, both workerds with their wolves nested, the console and my-hub's facts in one card, and keeps the Mac's facts as an unchecked card", () => {
		const snap: HealthSnapshotView = {
			checkedAt: null,
			intervalMs: 5000,
			hosts: [{ id: "my-hub", label: "my-hub", isThisConsole: true, platform: "linux" }],
			links: [link("hubd", "my-hub"), link("workerd", "my-hub"), link("workerd-wolves", "my-hub"), link("wolfd@alpha", "my-hub", { via: "workerd-wolves" })],
		};
		assert.deepEqual(shape(groupByHost(snap)), [
			{ id: "my-hub", label: "my-hub", checked: true, console: true, facts: "my-hub", hub: "hubd", workerds: [["workerd", []], ["workerd-wolves", ["wolfd@alpha"]]], wolves: [] },
			{ id: "mac", label: "Mac", checked: false, console: false, facts: "Mac", hub: null, workerds: [], wolves: [] },
		]);
	});

	it("puts my-hub's hub, its workerd-wolves (a different hub host id) and wolfd@alpha in ONE my-hub card when they report the machine my-hub, while the console stays on its own machine", () => {
		const snap: HealthSnapshotView = {
			checkedAt: null,
			intervalMs: 5000,
			hosts: [
				{ id: "luka-air", label: "Mac", isThisConsole: true, platform: "darwin" },
				{ id: "my-hub", label: "my-hub", isThisConsole: false },
			],
			links: [link("hubd", "my-hub"), link("workerd-wolves", "my-hub"), link("wolfd@alpha", "my-hub", { via: "workerd-wolves" })],
		};
		assert.deepEqual(
			shape(groupByHost(snap)).filter((c) => c.checked).map((c) => [c.id, c.console, c.hub, c.workerds]),
			[["luka-air", true, null, []], ["my-hub", false, "hubd", [["workerd-wolves", ["wolfd@alpha"]]]]],
		);
	});

	it("on the Mac orders this console's host first, then the hub's host, then the rest by label; a wolf without a workerd sits loose in its host", () => {
		const snap: HealthSnapshotView = {
			checkedAt: null,
			intervalMs: 5000,
			hosts: [
				{ id: "build-box", label: "build-box", isThisConsole: false },
				{ id: "my-hub", label: "my-hub", isThisConsole: false },
				{ id: "luka-air", label: "Mac", isThisConsole: true, platform: "darwin" },
			],
			links: [
				link("hubd", "my-hub"),
				link("workerd-ci", "build-box"),
				link("workerd", "luka-air"),
				link("wolfd@alpha", "luka-air", { via: "workerd" }),
				link("wolfd@ada", "build-box"),
			],
		};
		assert.deepEqual(shape(groupByHost(snap)), [
			{ id: "luka-air", label: "Mac", checked: true, console: true, facts: "Mac", hub: null, workerds: [["workerd", ["wolfd@alpha"]]], wolves: [] },
			{ id: "my-hub", label: "my-hub", checked: true, console: false, facts: "my-hub", hub: "hubd", workerds: [], wolves: [] },
			{ id: "build-box", label: "build-box", checked: true, console: false, facts: null, hub: null, workerds: [["workerd-ci", []]], wolves: ["wolfd@ada"] },
		]);
	});

	it("the hub's host without a map name (an older hubd seen by IP) is my-hub's card, joined by the hub's my-hub entry; a look-alike name gets nothing of my-hub", () => {
		const snap: HealthSnapshotView = {
			checkedAt: null,
			intervalMs: 5000,
			hosts: [
				{ id: "luka-air", label: "Mac", isThisConsole: true, platform: "darwin" },
				{ id: "100.64.0.1", label: "100.64.0.1", isThisConsole: false },
				{ id: "my-hub", label: "my-hub", isThisConsole: false, hubId: "sfo" },
				{ id: "my-hub0", label: "my-hub0", isThisConsole: false, hubId: "x" },
			],
			links: [
				link("hubd", "100.64.0.1"),
				link("workerd", "luka-air"),
				link("hub-link@sfo", "my-hub", { source: "hub" }),
				link("wolfd@alpha", "my-hub", { via: "hub-link@sfo", source: "hub" }),
				link("hub-link@x", "my-hub0", { source: "hub" }),
			],
		};
		assert.deepEqual(shape(groupByHost(snap)), [
			{ id: "luka-air", label: "Mac", checked: true, console: true, facts: "Mac", hub: null, workerds: [["workerd", []]], wolves: [] },
			{ id: "my-hub", label: "my-hub", checked: true, console: false, facts: "my-hub", hub: "hubd", workerds: [["hub-link@sfo", ["wolfd@alpha"]]], wolves: [] },
			{ id: "my-hub0", label: "my-hub0", checked: true, console: false, facts: null, hub: null, workerds: [["hub-link@x", []]], wolves: [] },
		]);
	});

	it("carries the commands a host advertised onto its card", () => {
		const snap: HealthSnapshotView = { checkedAt: null, intervalMs: 5000, hosts: [{ id: "luka-air", label: "Mac", isThisConsole: true, platform: "darwin" }, { id: "my-hub", label: "my-hub", isThisConsole: false, commands: ["wolves.restart"] }], links: [link("workerd", "luka-air"), link("workerd-x", "my-hub")] };
		assert.deepEqual(groupByHost(snap).map((c) => [c.id, c.commands]), [["luka-air", undefined], ["my-hub", ["wolves.restart"]]]);
	});

	it("always yields exactly one console card (the update controls live there), with an empty host list or a host list that omits the console", () => {
		for (const hosts of [undefined, [], [{ id: "my-hub", label: "my-hub", isThisConsole: false }]]) {
			const snap: HealthSnapshotView = { checkedAt: null, intervalMs: 5000, ...(hosts ? { hosts } : {}), links: [link("workerd", "my-hub")] };
			assert.equal(groupByHost(snap).filter((c) => c.console).length, 1, JSON.stringify(hosts));
		}
	});
});
