/** Seams: src/systems/usage api (filters reach the SDK), model (sums, groups, load guard), and the system's import guard. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { UsageStats } from "@wolfpack/client";
import { fetchUsagePage, fetchUsageStats, type UsageApi } from "../../../src/systems/usage/api/usage-api.ts";
import { activeChips, createLatest, labelIndexes, shortDate, summarize } from "../../../src/systems/usage/model/usage-model.ts";

const m = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 0, otherUsd: 0, unpriced: 0, calls: 0 };
const stats: UsageStats = {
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

	it("sorts a day grouping oldest first whatever the cost", () => {
		const days: UsageStats = {
			by: "day",
			groups: [
				{ key: "2026-12-02", ...m, apiUsd: 9 },
				{ key: "2026-12-01", ...m, apiUsd: 1 },
			],
			total: { ...m, apiUsd: 10 },
		};
		assert.deepEqual(summarize(days).lines.map((l) => l.key), ["2026-12-01", "2026-12-02"]);
	});

	it("gives every group a zero share when the total cost is zero", () => {
		const free: UsageStats = { by: "wolf", groups: [{ key: "a", ...m, calls: 1 }, { key: "b", ...m, calls: 2 }], total: { ...m, calls: 3 } };
		assert.deepEqual(summarize(free).lines.map((l) => [l.key, l.share]), [["a", 0], ["b", 0]]);
	});

	it("treats only the newest load ticket as current", () => {
		const latest = createLatest();
		const slow = latest.next();
		const fast = latest.next();
		assert.equal(latest.isCurrent(slow), false);
		assert.equal(latest.isCurrent(fast), true);
	});
});

describe("usage chart and chips", () => {
	it("shortens a UTC day key to day and month and leaves other keys alone", () => {
		assert.equal(shortDate("2026-11-29"), "29 Nov");
		assert.equal(shortDate("2026-12-01"), "1 Dec");
		assert.equal(shortDate("(none)"), "(none)");
	});

	it("thins bar labels evenly, always keeping the first bar", () => {
		assert.deepEqual(labelIndexes(5, 8), [0, 1, 2, 3, 4]);
		assert.deepEqual(labelIndexes(10, 4), [0, 3, 6, 9]);
		assert.deepEqual(labelIndexes(0, 4), []);
	});

	it("lists only the filters that are set, in a fixed order, as removable chips", () => {
		assert.deepEqual(activeChips({ wolf: "scout", since: "2026-11-01", item: " ", step: "chat" }), [
			{ key: "since", text: "Since 2026-11-01" },
			{ key: "wolf", text: "Wolf: scout" },
			{ key: "step", text: "Step: chat" },
		]);
		assert.deepEqual(activeChips({}), []);
	});
});

describe("usage api", () => {
	it("passes filters through and drops empty ones", async () => {
		const seen: unknown[] = [];
		const api: UsageApi = {
			usage: {
				list: async (a) => { seen.push(a); return { items: [], next: null }; },
				stats: async (a) => { seen.push(a); return stats; },
				record: async () => ({ rows: 0, replaced: false }),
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
	it("tracked files import no chats/jobs store or server code and name no /api route", () => {
		const consoleDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
		const files = spawnSync("git", ["ls-files", "src/systems/usage"], { cwd: consoleDir, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
		assert.ok(files.length >= 5);
		const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
		const apiLiteral = /(["'`])[^"'`\n]*\/api\/[^"'`\n]*\1/;
		for (const f of files) {
			const text = readFileSync(join(consoleDir, f), "utf8");
			for (const [, spec] of text.matchAll(specifier)) assert.doesNotMatch(spec!, /src\/server|store\/(chats|jobs)/, `${f} imports ${spec}`);
			// Import specifiers are checked above; a relative "../api/…" import is this system's own api folder, not a route.
			assert.doesNotMatch(text.replace(specifier, ""), apiLiteral, f);
		}
	});
});
