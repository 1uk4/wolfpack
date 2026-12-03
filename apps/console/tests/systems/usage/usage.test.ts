/** Seams: src/systems/usage api (filters reach the SDK), model (sums and groups), and the system's import guard. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { fetchUsagePage, fetchUsageStats, type UsageSdk, type UsageStatsResult } from "../../../src/systems/usage/api/usage-api.ts";
import { summarize } from "../../../src/systems/usage/model/usage-model.ts";

const m = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 0, calls: 0 };
const stats: UsageStatsResult = {
	by: "workspace",
	groups: [
		{ key: "(none)", ...m, calls: 2, input: 100, output: 50, apiUsd: 1 },
		{ key: "alpha", ...m, calls: 3, input: 1000, cacheRead: 500, apiUsd: 2, notionalUsd: 5, unpriced: 1 },
	],
	total: { ...m, calls: 5, input: 1100, output: 50, cacheRead: 500, apiUsd: 3, notionalUsd: 5, unpriced: 1 },
};

describe("usage model", () => {
	it("sums tokens and cost per group, keeps (none) as a group, and sorts by cost", () => {
		const { lines, total } = summarize(stats);
		assert.deepEqual(lines.map((l) => [l.key, l.tokens, l.costUsd, l.share]), [
			["alpha", 1500, 7, 7 / 8],
			["(none)", 150, 1, 1 / 8],
		]);
		assert.deepEqual(total, { calls: 5, tokens: 1650, costUsd: 8, unpriced: 1 });
	});
});

describe("usage api", () => {
	it("passes filters through and drops empty ones", async () => {
		const seen: unknown[] = [];
		const api: UsageSdk = {
			usage: {
				list: async (a) => { seen.push(a); return { items: [] }; },
				stats: async (a) => { seen.push(a); return stats; },
			},
		};
		await fetchUsageStats(api, "step", { since: "2026-12-01", wolf: "ranger", item: "  " });
		await fetchUsagePage(api, { machine: "mac", step: "chat" }, "c1", 25);
		assert.deepEqual(seen, [
			{ query: { since: "2026-12-01", wolf: "ranger", by: "step" } },
			{ query: { machine: "mac", step: "chat", limit: 25, cursor: "c1" } },
		]);
	});
});

describe("usage system guard", () => {
	it("tracked files import no chats/jobs store, no server code and call no /api route", () => {
		const consoleDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
		const files = spawnSync("git", ["ls-files", "src/systems/usage"], { cwd: consoleDir, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
		assert.ok(files.length >= 5);
		for (const f of files) {
			const text = readFileSync(join(consoleDir, f), "utf8");
			assert.doesNotMatch(text, /store\/(chats|jobs)|src\/server|\/server\//, f);
			assert.doesNotMatch(text, /["'`]\/api\//, f); // a quoted route, not the api/ folder
		}
	});
});
