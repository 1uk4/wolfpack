/**
 * Graph persistence: the pure rules (src/core/graph/graph-persistence.ts) and the
 * console-store round trip (positions.json under an isolated WOLFPACK_DATA_DIR).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
	mergePositions,
	parseCamera,
	resolvePositions,
	sanitizePositions,
} from "../../../src/core/graph/graph-persistence.ts";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "wp-graph-pos-"));
process.env.WOLFPACK_DATA_DIR = TMP;
const { commitGraphPositions, graphPositions } = await import("../../../src/server/kb/graph-positions.ts");
const { POSITIONS_FILE } = await import("../../../config.ts");

describe("sanitizePositions", () => {
	it("keeps finite coordinates for KB node ids, clamps absurd ones", () => {
		const out = sanitizePositions({
			"ent:a": { x: 1.5, y: -2 },
			"work:b": { x: 1e12, y: -1e12 },
			"dom:c": { x: 0, y: 0 },
		});
		assert.deepEqual(out["ent:a"], { x: 1.5, y: -2 });
		assert.equal("work:b" in out, false); // beyond MAX_COORD is dropped, not clamped
		assert.ok("dom:c" in out);
	});

	it("keeps Factory node positions (fac: ids) so a reload does not re-place them", () => {
		assert.deepEqual(sanitizePositions({ "fac:wolfpack": { x: 3, y: -4 } }), { "fac:wolfpack": { x: 3, y: -4 } });
	});

	it("keeps workspace node positions (facs:<ws>, br:ws:<ws>:<branch>) like wolf nodes, so a moved one starts there after a reload", () => {
		const saved = { "facs:acme": { x: 5, y: 6 }, "br:ws:acme:feat/aB3dEf9-login": { x: -7, y: 8 } };
		assert.deepEqual(sanitizePositions(saved), saved);
	});

	it("keeps wolf positions (home:<wolf>, feature:<workId>) so a dropped wolf starts there after a reload", () => {
		const saved = { "home:alpha": { x: 1, y: 2 }, "feature:work-wolfpack-abc": { x: -3, y: 4 } };
		assert.deepEqual(sanitizePositions(saved), saved);
	});

	it("drops garbage: non-finite, wrong types, ids outside the KB namespace, prototype keys", () => {
		const out = sanitizePositions({
			"ent:nan": { x: Number.NaN, y: 0 },
			"ent:inf": { x: Infinity, y: 0 },
			"ent:str": { x: "1", y: 2 },
			"ent:null": null,
			"ent:arr": [1, 2],
			plain: { x: 1, y: 1 },
			__proto__: { x: 1, y: 1 },
			"": { x: 1, y: 1 },
			["x:".padEnd(600, "y")]: { x: 1, y: 1 },
		});
		assert.deepEqual(out, {});
	});

	it("non-objects become an empty map", () => {
		for (const bad of [null, undefined, 3, "x", [], true]) assert.deepEqual(sanitizePositions(bad), {});
	});

	it("tolerates the { positions } envelope", () => {
		assert.deepEqual(sanitizePositions({ positions: { "ent:a": { x: 1, y: 2 } } }), { "ent:a": { x: 1, y: 2 } });
	});
});

describe("mergePositions", () => {
	it("incoming wins per id; ids it doesn't mention are kept (hidden layers)", () => {
		const merged = mergePositions(
			{ "ent:a": { x: 1, y: 1 }, "den:alpha:t": { x: 9, y: 9 } },
			{ "ent:a": { x: 2, y: 2 }, "ent:b": { x: 3, y: 3 } },
		);
		assert.deepEqual(merged, { "ent:a": { x: 2, y: 2 }, "den:alpha:t": { x: 9, y: 9 }, "ent:b": { x: 3, y: 3 } });
	});

	it("over the cap, the oldest-stored ids go first and fresh commits survive", () => {
		const stored = { "ent:1": { x: 1, y: 1 }, "ent:2": { x: 2, y: 2 }, "ent:3": { x: 3, y: 3 } };
		const merged = mergePositions(stored, { "ent:2": { x: 20, y: 20 }, "ent:4": { x: 4, y: 4 } }, 3);
		assert.deepEqual(Object.keys(merged), ["ent:3", "ent:2", "ent:4"]);
		assert.deepEqual(merged["ent:2"], { x: 20, y: 20 });
	});

	it("does not mutate its inputs", () => {
		const stored = { "ent:1": { x: 1, y: 1 } };
		mergePositions(stored, { "ent:2": { x: 2, y: 2 } });
		assert.deepEqual(Object.keys(stored), ["ent:1"]);
	});
});

describe("resolvePositions", () => {
	const nodes = ["a", "b", "c", "d"].map((id) => ({ id }));
	const edges = [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "d" }];

	it("known positions are kept exactly; only the missing nodes are placed", () => {
		const known = new Map([["a", { x: 100, y: 100 }], ["b", { x: 140, y: 100 }], ["c", { x: 180, y: 100 }]]);
		const { positions, added } = resolvePositions(nodes, edges, known);
		assert.deepEqual(added, ["d"]);
		for (const id of ["a", "b", "c"]) assert.deepEqual(positions.get(id), known.get(id));
		const d = positions.get("d")!;
		assert.ok(Number.isFinite(d.x) && Number.isFinite(d.y));
		assert.ok(Math.hypot(d.x - 180, d.y - 100) < 400, "the new node lands near its neighbour");
	});

	it("nothing missing → nothing added; extra known ids are ignored", () => {
		const known = new Map(nodes.map((n, i) => [n.id, { x: i, y: i }] as const));
		known.set("elsewhere", { x: 9, y: 9 });
		const { positions, added } = resolvePositions(nodes, edges, known);
		assert.deepEqual(added, []);
		assert.equal(positions.size, 4);
	});

	it("from scratch it lays everything out, deterministically", () => {
		const first = resolvePositions(nodes, edges, new Map());
		const second = resolvePositions(nodes, edges, new Map());
		assert.deepEqual(first.added, ["a", "b", "c", "d"]);
		assert.deepEqual([...first.positions], [...second.positions]);
	});
});

describe("resolvePositions drift", () => {
	/** A healthy layout: 16x15 grid, 120 apart, spanning about ±900, chained edges. */
	const healthy = (): { nodes: { id: string }[]; edges: { from: string; to: string }[]; known: Map<string, { x: number; y: number }> } => {
		const nodes: { id: string }[] = [];
		const edges: { from: string; to: string }[] = [];
		const known = new Map<string, { x: number; y: number }>();
		for (let i = 0; i < 16; i++) {
			for (let j = 0; j < 15; j++) {
				const id = `ent:g${i}_${j}`;
				nodes.push({ id });
				known.set(id, { x: (i - 7.5) * 120, y: (j - 7) * 120 });
				if (j > 0) edges.push({ from: `ent:g${i}_${j - 1}`, to: id });
			}
		}
		return { nodes, edges, known };
	};

	it("20 batches of 50 new chained nodes keep the layout near the origin and bounded", () => {
		const { nodes, edges, known } = healthy();
		let positions = known;
		for (let b = 0; b < 20; b++) {
			for (let j = 0; j < 50; j++) {
				const id = `work:b${b}_${j}`;
				nodes.push({ id });
				// each batch is its own chain (no anchored neighbour yet), so it lands on the rim
				if (j > 0) edges.push({ from: `work:b${b}_${j - 1}`, to: id });
			}
			positions = resolvePositions(nodes, edges, positions).positions;
		}
		let sx = 0;
		let sy = 0;
		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		for (const p of positions.values()) {
			sx += p.x;
			sy += p.y;
			minX = Math.min(minX, p.x);
			maxX = Math.max(maxX, p.x);
			minY = Math.min(minY, p.y);
			maxY = Math.max(maxY, p.y);
		}
		// Measured: bbox 2919x2966 on the Mac, 2895x3010 on CI (platform float noise; free-settling chains, work-wolfpack-1sWb8GF); the pre-fix layout gave 4031x4010. 3500 leaves margin yet still catches that drift. Centroid was 66.
		assert.ok(Math.hypot(sx / positions.size, sy / positions.size) < 100, "centroid within 100 of the origin");
		assert.ok(maxX - minX < 3500 && maxY - minY < 3500, `bbox ${Math.round(maxX - minX)}x${Math.round(maxY - minY)} stays under 3500`);
	});

	// Kept: the "nothing missing" test above checks only `added` and the size, not that
	// every position is returned untouched, which is what a settled healthy layout needs.
	it("a healthy layout with no new nodes is returned unchanged", () => {
		const { nodes, edges, known } = healthy();
		const { positions, added } = resolvePositions(nodes, edges, known);
		assert.deepEqual(added, []);
		assert.deepEqual(positions, known);
	});
});

describe("resolvePositions: a subtree arriving after the rest", () => {
	// A Factory (work items) loads after the KB: its nodes are new, linked only to each other
	// and to one anchored node. They must settle like a fresh layout, not stay pinned on the rim
	// (they then sat bunched, and snapped out on the first drag).
	it("settles a new connected subtree as tightly as a fresh layout does", () => {
		const old = ["hub", ...Array.from({ length: 30 }, (_, i) => `e${i}`)];
		const fresh = ["fac", "mid", ...Array.from({ length: 12 }, (_, i) => `t${i}`)];
		const nodes = [...old, ...fresh].map((id) => ({ id }));
		const edges = [
			...old.slice(1).map((e) => ({ from: "hub", to: e })),
			{ from: "hub", to: "fac" },
			{ from: "fac", to: "mid" },
			...fresh.slice(2).map((t) => ({ from: "mid", to: t })),
		];
		const oldIds = new Set(old);
		const known = resolvePositions(
			nodes.filter((n) => oldIds.has(n.id)),
			edges.filter((e) => oldIds.has(e.from) && oldIds.has(e.to)),
			new Map(),
		).positions;
		const reach = (positions: Map<string, { x: number; y: number }>) => {
			const ts = fresh.slice(2).map((id) => positions.get(id)!);
			const mid = positions.get("mid")!;
			return ts.reduce((s, p) => s + Math.hypot(p.x - mid.x, p.y - mid.y), 0) / ts.length;
		};
		const staged = reach(resolvePositions(nodes, edges, known).positions);
		const together = reach(resolvePositions(nodes, edges, new Map()).positions);
		assert.ok(staged < together * 1.2, `staged ${Math.round(staged)} vs fresh ${Math.round(together)}`);
	});
});

describe("parseCamera", () => {
	it("round-trips a stored camera", () => {
		assert.deepEqual(parseCamera(JSON.stringify({ k: 2, x: -10, y: 5 })), { k: 2, x: -10, y: 5 });
		assert.deepEqual(parseCamera({ k: 0.5, x: 0, y: 0 }), { k: 0.5, x: 0, y: 0 });
	});
	it("rejects corrupt or invalid cameras", () => {
		for (const bad of [null, undefined, "", "not json", "{}", { k: 0, x: 0, y: 0 }, { k: -1, x: 0, y: 0 }, { k: 1, x: Number.NaN, y: 0 }, { k: "1", x: 0, y: 0 }, 5]) {
			assert.equal(parseCamera(bad), null, JSON.stringify(bad));
		}
	});
});

describe("the positions store (console data dir)", () => {
	it("starts empty and writes nothing on read", () => {
		assert.deepEqual(graphPositions(), {});
		assert.ok(!fs.existsSync(POSITIONS_FILE));
	});

	it("commit sanitizes, merges over what is stored, and persists a plain id → {x,y} map", () => {
		assert.deepEqual(commitGraphPositions({ "ent:a": { x: 1, y: 2 }, bad: { x: 1, y: 1 }, "ent:n": { x: Number.NaN, y: 0 } }), { "ent:a": { x: 1, y: 2 } });
		commitGraphPositions({ "den:alpha:t": { x: 5, y: 6 } });
		commitGraphPositions({ "ent:a": { x: 10, y: 20 } });
		assert.deepEqual(graphPositions(), { "ent:a": { x: 10, y: 20 }, "den:alpha:t": { x: 5, y: 6 } });
		assert.deepEqual(JSON.parse(fs.readFileSync(POSITIONS_FILE, "utf8")), { "den:alpha:t": { x: 5, y: 6 }, "ent:a": { x: 10, y: 20 } });
	});

	it("an empty or invalid commit writes nothing", () => {
		const before = fs.readFileSync(POSITIONS_FILE, "utf8");
		assert.deepEqual(commitGraphPositions({}), {});
		assert.deepEqual(commitGraphPositions("junk"), {});
		assert.equal(fs.readFileSync(POSITIONS_FILE, "utf8"), before);
	});

	it("a corrupt file reads as empty; the next commit repairs it; no temp files linger", () => {
		fs.writeFileSync(POSITIONS_FILE, "{not json");
		assert.deepEqual(graphPositions(), {});
		commitGraphPositions({ "ent:z": { x: 1, y: 1 } });
		assert.deepEqual(graphPositions(), { "ent:z": { x: 1, y: 1 } });
		assert.deepEqual(fs.readdirSync(path.dirname(POSITIONS_FILE)).filter((f) => f.includes(".tmp-")), []);
	});
});

process.on("exit", () => fs.rmSync(TMP, { recursive: true, force: true }));

describe("sanitizePositions id namespace", () => {
	it("only dom|sec|ent|work|den prefixes are storable", () => {
		const out = sanitizePositions({ "foo:bar": { x: 1, y: 1 }, "ent:ok": { x: 1, y: 1 }, "den:alpha:t": { x: 2, y: 2 }, "node:1": { x: 1, y: 1 } });
		assert.deepEqual(Object.keys(out).sort(), ["den:alpha:t", "ent:ok"]);
	});
});
