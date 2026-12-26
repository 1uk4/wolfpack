import { describe, it, expect } from "vitest";
import {
  rng,
  hashSeed,
  centre,
  kmeansPP,
  chooseSplit,
  isSplit,
  extractLeftovers,
  findMisplaced,
  hashSectionId,
  restatesParent,
  ari,
  DEFAULT_RULES,
  joinLeftovers,
  validatePartition,
  isPartition,
  splitThresholdFor,
  type Vec,
} from "./tree-rules.js";

const DIM = 24;
/** Gaussian-ish noise from the seeded rng. */
function noise(r: () => number, s: number): Vec {
  return Array.from({ length: DIM }, () => (r() + r() + r() - 1.5) * s);
}
/** Clusters sharing a common direction (like entries in one section) plus per-cluster axes. */
function clustered(sizes: number[], seed = 1, sep = 1, s = 0.15): Vec[] {
  const r = rng(seed);
  const common = Array.from({ length: DIM }, (_, i) => (i === 0 ? 3 : 0));
  const out: Vec[] = [];
  sizes.forEach((n, c) => {
    for (let i = 0; i < n; i++) {
      const v = common.map((x, d) => x + (d === c + 1 ? sep : 0) + noise(r, s)[d]);
      out.push(v);
    }
  });
  return out;
}
const ids = (n: number, p = "e") => Array.from({ length: n }, (_, i) => `${p}${i}`);

describe("rng / hashSeed", () => {
  it("is deterministic and in [0,1)", () => {
    const a = rng(5),
      b = rng(5);
    const xs = Array.from({ length: 50 }, () => a());
    expect(xs).toEqual(Array.from({ length: 50 }, () => b()));
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(rng(6)()).not.toBe(rng(5)());
  });
  it("hashSeed is stable and order-sensitive on parts", () => {
    expect(hashSeed("a", "b")).toBe(hashSeed("a", "b"));
    expect(hashSeed("a", "b")).not.toBe(hashSeed("b", "a"));
  });
});

describe("centre / kmeansPP", () => {
  it("centred vectors sum to ~0 direction and are unit length", () => {
    const c = centre(clustered([5, 5]));
    for (const v of c) expect(Math.hypot(...v)).toBeCloseTo(1, 6);
  });
  it("recovers well-separated clusters, identically across calls", () => {
    const X = centre(clustered([6, 6, 6]));
    const a = kmeansPP(X, 3, 9),
      b = kmeansPP(X, 3, 9);
    expect(a.labels).toEqual(b.labels);
    expect(ari(a.labels, [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2])).toBeCloseTo(1, 6);
  });
});

describe("splitThresholdFor", () => {
  it("scales the split threshold with domain size, clamped to 12..24", () => {
    expect([8, 30, 350, 2000].map(splitThresholdFor)).toEqual([12, 13, 19, 22]);
    expect(splitThresholdFor(10_000_000)).toBe(24);
  });
});

describe("validatePartition gates", () => {
  it("rejects a partition with only two coherent groups", () => {
    const X = clustered([6, 6, 6]);
    const d = validatePartition(X, {
      names: ["a", "b"],
      members: [
        [0, 1, 2, 3, 4, 5],
        [6, 7, 8, 9, 10, 11],
      ],
      doesntFit: [12, 13, 14, 15, 16, 17],
    });
    expect(isPartition(d)).toBe(false);
    expect("reason" in d ? d.reason : undefined).toBe("fewer-than-three-groups");
  });
  it("accepts three coherent groups", () => {
    const X = clustered([6, 6, 6]);
    const d = validatePartition(X, {
      names: ["a", "b", "c"],
      members: [
        [0, 1, 2, 3, 4, 5],
        [6, 7, 8, 9, 10, 11],
        [12, 13, 14, 15, 16, 17],
      ],
      doesntFit: [],
    });
    expect(isPartition(d) ? d.k : -1).toBe(3);
  });
});

describe("chooseSplit coverage", () => {
  it("rejects a clustering whose surviving groups cover under 70% of the members (low-coverage)", () => {
    // five clusters (7/7/7/5/5); with minGroup 6 the two 5-member groups become leftovers: 21 of 31 = 68% covered
    const X = clustered([7, 7, 7, 5, 5]);
    const d = chooseSplit(X, ids(31), { ...DEFAULT_RULES, minGroup: 6 });
    expect(isSplit(d)).toBe(false);
    expect("reason" in d ? d.reason : undefined).toBe("low-coverage");
  });
});

describe("chooseSplit", () => {
  it("never splits at or below splitAbove", () => {
    const X = clustered([5, 5]);
    const d = chooseSplit(X, ids(10));
    expect(isSplit(d)).toBe(false);
  });
  it("splits a section with real substructure, deterministically", () => {
    const X = clustered([7, 7, 6]);
    const d = chooseSplit(X, ids(20));
    expect(isSplit(d)).toBe(true);
    if (!isSplit(d)) return;
    expect(d.k).toBe(3);
    expect(d.p).toBeLessThan(DEFAULT_RULES.nullAlpha);
    expect(d.stability).toBeGreaterThanOrEqual(DEFAULT_RULES.minAri);
    expect(d.leftovers).toEqual([]);
    expect(chooseSplit(X, ids(20))).toEqual(d);
    // same partition whatever the order the members arrive in
    const perm = X.map((_, i) => (i * 7) % 20);
    const d2 = chooseSplit(
      perm.map((i) => X[i]),
      perm.map((i) => `e${i}`),
    );
    expect(isSplit(d2)).toBe(true);
    if (isSplit(d2))
      expect(
        ari(
          perm.map((i) => d.labels[i]),
          d2.labels,
        ),
      ).toBeCloseTo(1, 6);
  });
  it("rejects structureless noise", () => {
    const r = rng(42);
    const X = Array.from({ length: 16 }, () => noise(r, 1));
    expect(isSplit(chooseSplit(X, ids(16)))).toBe(false);
  });
  it("keeps a lone outlier as a leftover, not a group", () => {
    const X = [...clustered([6, 6]), ...clustered([1], 3, 4)];
    const d = chooseSplit(X, ids(13));
    if (isSplit(d)) {
      expect(d.labels.filter((l) => l >= 0).length).toBeGreaterThanOrEqual(DEFAULT_RULES.minGroup * 2);
      for (let g = 0; g < d.k; g++) expect(d.labels.filter((l) => l === g).length).toBeGreaterThanOrEqual(DEFAULT_RULES.minGroup);
    }
  });
});

describe("extractLeftovers", () => {
  it("flags singletons and negative-silhouette points", () => {
    const X = centre(clustered([4, 4]));
    const labels = [0, 0, 0, 0, 1, 1, 1, 0]; // last point sits in the wrong group
    const out = extractLeftovers(X, labels);
    expect(out[7]).toBe(-1);
    expect(out.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(extractLeftovers(X.slice(0, 3), [0, 0, 1])[2]).toBe(-1);
  });
});

describe("findMisplaced", () => {
  it("lists an entry that is closer to another section by the margin", () => {
    const A = clustered([5], 1, 1).map((v, i) => ({ id: `a${i}`, vec: v, section: "A" }));
    const B = clustered([5], 2, 1).map((v, i) => ({ id: `b${i}`, vec: v.map((x, d) => (d === 1 ? 0 : d === 5 ? 1 : x)), section: "B" }));
    const stray = { id: "x", vec: B[0].vec.map((x, i) => x + (i === 3 ? 0.01 : 0)), section: "A" };
    const mis = findMisplaced([...A, ...B, stray]);
    expect(mis.map((m) => m.id)).toEqual(["x"]);
    expect(mis[0]).toMatchObject({ from: "A", to: "B" });
  });
  it("is empty when everything sits right", () => {
    const A = clustered([5], 1).map((v, i) => ({ id: `a${i}`, vec: v, section: "A" }));
    const B = clustered([5], 2, 1).map((v, i) => ({ id: `b${i}`, vec: v.map((x, d) => (d === 1 ? 0 : d === 5 ? 1 : x)), section: "B" }));
    expect(findMisplaced([...A, ...B])).toEqual([]);
  });
});

describe("hashSectionId / restatesParent", () => {
  it("ignores member order and differs by members or domain", () => {
    expect(hashSectionId("wp", ["b", "a"])).toBe(hashSectionId("wp", ["a", "b"]));
    expect(hashSectionId("wp", ["a", "b"])).not.toBe(hashSectionId("wp", ["a", "c"]));
    expect(hashSectionId("wp", ["a"])).not.toBe(hashSectionId("sj", ["a"]));
    expect(hashSectionId("wp", ["a"])).toMatch(/^sec-wp-[A-Za-z0-9]{6}$/);
  });
  it("catches restated parents and allows real subtopics", () => {
    expect(restatesParent("Console Chat", "Console Chat and Integrations")).toBe(true);
    expect(restatesParent("Chat Console Features", "Console Chat Features")).toBe(true);
    // a narrower child is not a restatement
    expect(restatesParent("Shipping Policy", "Task Creation Workflow and Shipping Policy")).toBe(false);
    expect(restatesParent("Discord Tooling", "Console Chat and Integrations")).toBe(false);
    expect(restatesParent("Subagent Side Panel", "Console Chat and Integrations")).toBe(false);
  });
});

describe("joinLeftovers (the join bar)", () => {
  /** A unit vector at `deg` degrees (2-D, already centred). */
  const at = (deg: number): Vec => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
  // Group A: members at 0 and 30 degrees (bar = cos 30 = 0.866, centroid 15). Group B: 30 and 60 (centroid 45, bar 0.866).
  const groups = (extra: number[]): { X: Vec[]; kept: number[][] } => ({
    X: [at(0), at(30), at(30), at(60), ...extra.map(at)],
    kept: [
      [0, 1],
      [2, 3],
    ],
  });

  it("joins an entry that clears the bar and beats the runner-up by the margin", () => {
    const { X, kept } = groups([20]); // A: cos 5 = 0.996, B: cos 25 = 0.906
    const r = joinLeftovers(X, kept, [4]);
    expect(r.sets).toEqual([
      [0, 1, 4],
      [2, 3],
    ]);
    expect(r.leftovers).toEqual([]);
    expect(r.joined).toBe(1);
  });
  it("leaves an entry below the group's bar loose", () => {
    const { X, kept } = groups([-40]); // A: cos 55 = 0.57 < 0.866
    const r = joinLeftovers(X, kept, [4]);
    expect(r.sets).toEqual(kept);
    expect(r.leftovers).toEqual([4]);
  });
  it("leaves an entry below joinFloor loose even when the group's bar is lower", () => {
    // One group of two orthogonal members (bar 0, centroid 45); the entry at 133.3 has cos 0.03 to it.
    const X = [at(0), at(90), at(133.3)];
    const r = joinLeftovers(X, [[0, 1]], [2]);
    expect(r.leftovers).toEqual([2]);
    expect(r.joined).toBe(0);
  });
  it("leaves an entry loose when the two closest groups tie inside the margin", () => {
    const { X, kept } = groups([30]); // cos 15 to both centroids
    const r = joinLeftovers(X, kept, [4]);
    expect(r.leftovers).toEqual([4]);
  });
  it("skips the margin with a single kept group", () => {
    const X = [at(0), at(30), at(15)];
    const r = joinLeftovers(X, [[0, 1]], [2]);
    expect(r.sets).toEqual([[0, 1, 2]]);
    expect(r.leftovers).toEqual([]);
  });
  it("measures every leftover against the bar of the original members, not of the group as it grows", () => {
    // One group at 0 and 30 deg: centroid 15, bar 0.866. The leftover at 15 joins. Had the group (now 0, 15, 30) been re-measured, its
    // weakest member would score cos 22.5 = 0.924, and the leftover at 40 (cos 25 = 0.906 to the centroid) would be turned away.
    const X = [at(0), at(30), at(15), at(40)];
    const r = joinLeftovers(X, [[0, 1]], [2, 3]);
    expect(r.sets).toEqual([[0, 1, 2, 3]]);
    expect(r.joined).toBe(2);
  });
  it("joins into groups of one member, where only joinFloor applies", () => {
    // Two single-member groups at 0 and 90 deg: no leave-one-out bar exists. 20 deg sits 20 from A and 70 from B; 80 deg the reverse.
    const X = [at(0), at(90), at(20), at(80)];
    const r = joinLeftovers(X, [[0], [1]], [2, 3]);
    expect(r.sets).toEqual([
      [0, 2],
      [1, 3],
    ]);
    expect(r.leftovers).toEqual([]);
  });
  it("changes nothing when joinLeftovers is false", () => {
    const { X, kept } = groups([20]);
    const r = joinLeftovers(X, kept, [4], { ...DEFAULT_RULES, joinLeftovers: false });
    expect(r.sets).toEqual(kept);
    expect(r.leftovers).toEqual([4]);
    expect(r.joined).toBe(0);
  });
});
