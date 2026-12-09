import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pendingCount, updateTargets } from "../../src/systems/pack/model/update-all.ts";

const row = (machine: string, name: string, available: string | null, commands: string[] = ["update.run"], state = "idle") => ({ machine, name, available, commands, state });
const machines = [{ id: "mac", link: "online" }, { id: "sfo", link: "online" }, { id: "gone", link: "offline" }];

describe("Update everything", () => {
	it("counts components with a newer version", () => {
		assert.equal(pendingCount([row("mac", "console", "0.1.23"), row("mac", "workerd", null), row("sfo", "hubd", "0.1.25")]), 2);
	});
	it("targets each online machine with pending updates once, skipping offline, installing and command-less ones", () => {
		const rows = [row("mac", "console", "1"), row("mac", "workerd", "2"), row("sfo", "hubd", "3", [], "idle"), row("gone", "workerd", "4"), row("sfo", "wolfd", "5", ["update.run"], "installing")];
		assert.deepEqual(updateTargets(machines, rows), ["mac"]);
	});
});
