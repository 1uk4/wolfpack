// Guards of the data layer (decision 0105): React Query lives only in the service layer, and views reach the hub only through a system's hooks.
// B2 migrates the systems in NOT_YET_MIGRATED one by one and deletes each name from the list; a name whose system already passes fails the test.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../src");

/** The systems whose views still load data with the old loaders (useLoad / useAction / the runtime client). B2 empties this list. Activity, Memory and Workspace hold no such call today, so the rule already covers them. */
const NOT_YET_MIGRATED: readonly string[] = ["graph", "knowledge", "pack", "settings", "thread", "updates", "usage"];

const files = (dir: string): string[] =>
	readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
	});
const ALL = files(SRC).map((p) => ({ path: relative(SRC, p), text: readFileSync(p, "utf8") }));
const SYSTEMS = readdirSync(join(SRC, "systems")).filter((n) => statSync(join(SRC, "systems", n)).isDirectory());

const inDataLayer = (path: string): boolean => path.startsWith("shared/data/") || /^systems\/[^/]+\/(service|hooks)\.tsx?$/.test(path);
const systemOf = (path: string): string | null => /^systems\/([^/]+)\//.exec(path)?.[1] ?? null;
/** A view file: under a system's views folder. */
const isView = (path: string): boolean => /^systems\/[^/]+\/views\//.test(path);

/** What a view must not do itself: call the SDK, reach the runtime client, or use the old loaders. */
const VIEW_DATA = /\bclient\.api\b|\buseRuntime\(\)\.client|\bapi\.[a-z]+\.[A-Za-z]+\(|shared\/app\/use-load"|shared\/app\/use-action"|\buseLoad\(/;

describe("data layer guards", () => {
	it("React Query is imported only by shared/data and a system's service.ts and hooks.ts", () => {
		const bad = ALL.filter((f) => !inDataLayer(f.path) && /@tanstack\/(react-query|query-persist-client-core)/.test(f.text)).map((f) => f.path);
		assert.deepEqual(bad, []);
	});

	it("raw query keys and useQuery/useMutation calls stay in the data layer", () => {
		const bad = ALL.filter((f) => !inDataLayer(f.path) && /\b(useQuery|useMutation|useInfiniteQuery|useQueryClient|queryKey)\b/.test(f.text)).map((f) => f.path);
		assert.deepEqual(bad, []);
	});

	it("views of a migrated system call no SDK client and no old loader", () => {
		const bad = ALL.filter((f) => {
			const sys = systemOf(f.path);
			return isView(f.path) && sys !== null && !NOT_YET_MIGRATED.includes(sys) && VIEW_DATA.test(f.text);
		}).map((f) => f.path);
		assert.deepEqual(bad, []);
	});

	it("the not-yet-migrated list names real systems that still break the rule, so migrating one removes it", () => {
		const unknown = NOT_YET_MIGRATED.filter((s) => !SYSTEMS.includes(s));
		assert.deepEqual(unknown, [], "a name in NOT_YET_MIGRATED is not a system");
		const clean = NOT_YET_MIGRATED.filter((s) => !ALL.some((f) => systemOf(f.path) === s && isView(f.path) && VIEW_DATA.test(f.text)) && !ALL.some((f) => systemOf(f.path) === s && /useLoad\(|useAction\(/.test(f.text)));
		assert.deepEqual(clean, [], "these systems pass already: delete them from NOT_YET_MIGRATED");
	});

	it("Work is migrated: it is not in the list", () => {
		assert.ok(SYSTEMS.includes("work"));
		assert.equal(NOT_YET_MIGRATED.includes("work"), false);
	});
});
