import { describe, it, expect } from "vitest";
import { findOverlaps, type OverlapSection } from "./overlap.js";

const sec = (id: string, domain = "personal", parent: string | null = null): OverlapSection =>
  ({ id, domain, parent, centroid: [] }) as unknown as OverlapSection;

/** sections: id -> entries [entryId, vector] */
function world(spec: Record<string, [string, number[]][]>) {
  const vectors = new Map<string, number[]>();
  const membership = new Map<string, string>();
  for (const [s, es] of Object.entries(spec))
    for (const [id, v] of es) {
      vectors.set(id, v);
      membership.set(id, s);
    }
  return { vectors, membership };
}

const A: [string, number[]][] = [
  ["a1", [1, 0.05]],
  ["a2", [1, -0.05]],
  ["a3", [1, 0]],
];
const B: [string, number[]][] = [
  ["b1", [0.05, 1]],
  ["b2", [-0.05, 1]],
  ["b3", [0, 1]],
];

describe("findOverlaps", () => {
  it("flags a planted stray that sits far closer to another section", () => {
    const w = world({ A: [...A, ["s", [0.1, 1]]], B });
    const r = findOverlaps({ sections: [sec("A"), sec("B")], ...w });
    expect(r.strays.map((s) => s.key)).toEqual(["stray|s"]);
    expect(r.strays[0]).toMatchObject({ from: "A", to: "B", crossDomain: false });
  });

  it("catches a large stray that dominates its own section's centroid (leave-one-out)", () => {
    // s is so large that the inclusive centroid of G points at s (cos 0.98), hiding it.
    const G: [string, number[]][] = [
      ["s", [0, 10]],
      ["g2", [1, 0]],
      ["g3", [1, 0]],
    ];
    const Bv: [string, number[]][] = [
      ["b1", [0, 1]],
      ["b2", [0, 1]],
      ["b3", [0, 1]],
    ];
    const r = findOverlaps({ sections: [sec("G"), sec("B")], ...world({ G, B: Bv }) });
    expect(r.strays).toEqual([
      { key: "stray|s", entryId: "s", domain: "personal", from: "G", to: "B", toDomain: "personal", crossDomain: false, fromScore: 0, toScore: 1 },
    ]);
  });

  it("marks a stray whose best section is in another domain as crossDomain", () => {
    const C: [string, number[]][] = B.map(([id, v]) => [`c${id}`, v]);
    const w = world({ A: [...A, ["s", [0.1, 1]]], C });
    const r = findOverlaps({ sections: [sec("A"), sec("C", "work")], ...w });
    expect(r.strays).toMatchObject([{ key: "stray|s", crossDomain: true, toDomain: "work" }]);
  });

  it("uses a target-independent key so a flipping best target keeps one identity", () => {
    const C: [string, number[]][] = [
      ["c1", [0.2, 1]],
      ["c2", [0.2, 1]],
      ["c3", [0.2, 1]],
    ];
    const one = findOverlaps({ sections: [sec("A"), sec("B")], ...world({ A: [...A, ["s", [0.1, 1]]], B }) });
    const two = findOverlaps({ sections: [sec("A"), sec("B"), sec("C")], ...world({ A: [...A, ["s", [0.1, 1]]], B, C }) });
    expect(one.strays[0].key).toBe(two.strays[0].key);
    expect(two.strays[0].to).toBe("C");
  });

  it("flags a stray at exactly the strayMargin and not below it", () => {
    const G: [string, number[]][] = [
      ["s", [0, 1]],
      ["g2", [1, 0]],
      ["g3", [1, 0]],
    ];
    const exact = world({
      G,
      B: [
        ["b1", [0, 1]],
        ["b2", [0, 1]],
        ["b3", [0, 1]],
      ],
    });
    expect(findOverlaps({ sections: [sec("G"), sec("B")], ...exact, thresholds: { strayMargin: 1 } }).strays).toHaveLength(1);
    const below = world({
      G,
      B: [
        ["b1", [0.1, 1]],
        ["b2", [0.1, 1]],
        ["b3", [0.1, 1]],
      ],
    });
    expect(findOverlaps({ sections: [sec("G"), sec("B")], ...below, thresholds: { strayMargin: 1 } }).strays).toEqual([]);
  });

  it("treats a section with exactly minMembers entries as live and fewer as tiny", () => {
    const w = world({ A: [...A, ["s", [0.1, 1]]], B });
    expect(findOverlaps({ sections: [sec("A"), sec("B")], ...w }).strays).toHaveLength(1);
    const r = findOverlaps({ sections: [sec("A"), sec("B")], ...w, thresholds: { minMembers: 4 } });
    expect(r.strays).toEqual([]);
    expect(r.skipped.tinySections).toBe(1);
  });

  it("never lets a section under minMembers win as a stray target", () => {
    const T: [string, number[]][] = [
      ["t1", [0.1, 1]],
      ["t2", [0.1, 1]],
    ];
    const r = findOverlaps({ sections: [sec("A"), sec("T")], ...world({ A: [...A, ["s", [0.1, 1]]], T }) });
    expect(r.strays).toEqual([]);
    expect(r.skipped.tinySections).toBe(1);
  });

  it("flags two same-domain sections whose centroids nearly coincide", () => {
    const P: [string, number[]][] = [
      ["p1", [1, 0.1]],
      ["p2", [1, 0.12]],
      ["p3", [1, 0.08]],
    ];
    const Q: [string, number[]][] = [
      ["q1", [1, 0.11]],
      ["q2", [1, 0.09]],
      ["q3", [1, 0.1]],
    ];
    const r = findOverlaps({ sections: [sec("Q"), sec("P")], ...world({ P, Q }) });
    expect(r.overlaps).toHaveLength(1);
    expect(r.overlaps[0]).toMatchObject({ key: "overlap|P|Q", a: "P", b: "Q" });
    expect(r.overlaps[0].centroidCos).toBeGreaterThan(0.99);
  });

  it("flags sections by member share when the centroids are far apart", () => {
    const P: [string, number[]][] = [
      ["p1", [1, 0]],
      ["p2", [1, 0]],
      ["p3", [0.2, 1]],
      ["p4", [0.2, 1]],
    ];
    const Q: [string, number[]][] = [
      ["q1", [0, 1]],
      ["q2", [0, 1]],
      ["q3", [0, 1]],
    ];
    const r = findOverlaps({ sections: [sec("P"), sec("Q")], ...world({ P, Q }) });
    expect(r.overlaps).toHaveLength(1);
    expect(r.overlaps[0]).toMatchObject({ key: "overlap|P|Q", aToB: 0.5, bToA: 0 });
    expect(r.overlaps[0].centroidCos).toBeLessThan(0.7);
  });

  it("does not flag sections for a single member closer to the other, even above the share threshold", () => {
    const P: [string, number[]][] = [
      ["p1", [1, 0]],
      ["p2", [1, 0]],
      ["p3", [0.2, 1]],
    ]; // 1/3 >= 0.3, but only one member
    const Q: [string, number[]][] = [
      ["q1", [0, 1]],
      ["q2", [0, 1]],
      ["q3", [0, 1]],
    ];
    const r = findOverlaps({ sections: [sec("P"), sec("Q")], ...world({ P, Q }) });
    expect(r.overlaps).toEqual([]);
  });

  it("does not count members that are only marginally closer to the other section", () => {
    // each P member is a hair closer to Q than to its own leave-one-out centroid (margin < 0.1)
    const P: [string, number[]][] = [
      ["p1", [1, 0.9]],
      ["p2", [1, 1]],
      ["p3", [1, 1.1]],
      ["p4", [1, 1.2]],
    ];
    const Q: [string, number[]][] = [
      ["q1", [0.8, 1]],
      ["q2", [0.8, 1]],
      ["q3", [0.8, 1]],
    ];
    const r = findOverlaps({ sections: [sec("P"), sec("Q")], ...world({ P, Q }), thresholds: { centroidCos: 2 } });
    expect(r.overlaps).toEqual([]);
  });

  it("does not flag a parent and its child, nor stray between them", () => {
    const P: [string, number[]][] = [
      ["p1", [1, 0.1]],
      ["p2", [1, 0.12]],
      ["p3", [1, 0.08]],
    ];
    const Q: [string, number[]][] = [
      ["q1", [1, 0.11]],
      ["q2", [1, 0.09]],
      ["q3", [1, 0.1]],
    ];
    const r = findOverlaps({ sections: [sec("P"), sec("Q", "personal", "P")], ...world({ P, Q }) });
    expect(r.overlaps).toEqual([]);
    expect(r.strays).toEqual([]);
  });

  it("does not flag a grandparent and its descendant", () => {
    const P: [string, number[]][] = [
      ["p1", [1, 0.1]],
      ["p2", [1, 0.12]],
      ["p3", [1, 0.08]],
    ];
    const Q: [string, number[]][] = [
      ["q1", [1, 0.11]],
      ["q2", [1, 0.09]],
      ["q3", [1, 0.1]],
      ["s", [0, 1]],
    ];
    const r = findOverlaps({
      sections: [sec("P"), sec("M", "personal", "P"), sec("Q", "personal", "M")],
      ...world({ P, Q }),
    });
    expect(r.overlaps).toEqual([]);
    expect(r.strays).toEqual([]);
  });

  it("scans only the given domain as source but still targets other domains", () => {
    const C: [string, number[]][] = [
      ["c1", [0, 1]],
      ["c2", [0, 1]],
      ["c3", [0, 1]],
    ];
    const D: [string, number[]][] = [
      ["d1", [1, 0]],
      ["d2", [1, 0]],
      ["d3", [1, 0]],
      ["w", [0.1, 1]],
    ];
    const w = world({ A: [...A, ["s", [0.1, 1]]], C, D });
    const sections = [sec("A"), sec("C", "work"), sec("D", "work")];
    const all = findOverlaps({ sections, ...w });
    expect(all.strays.map((s) => s.key)).toEqual(["stray|s", "stray|w"]);
    const r = findOverlaps({ sections, ...w, domain: "personal" });
    expect(r.strays).toMatchObject([{ key: "stray|s", to: "C", crossDomain: true }]);
    expect(r.overlaps).toEqual([]);
  });

  it("skips anchors, grouped entries and sections under three entries, and counts a missing vector", () => {
    const w = world({
      A: [...A, ["anc", [0.1, 1]], ["grp", [0.1, 1]], ["nov", [0.1, 1]]],
      B,
      T: [
        ["t1", [0, 1]],
        ["t2", [0, 1]],
      ],
    });
    w.vectors.delete("nov");
    const r = findOverlaps({ sections: [sec("A"), sec("B"), sec("T")], ...w, anchors: new Set(["anc"]), grouped: new Set(["grp"]) });
    expect(r.strays).toEqual([]);
    expect(r.skipped).toEqual({ noVector: 1, anchors: 1, grouped: 1, tinySections: 1 });
  });

  it("counts all-zero and non-finite vectors as missing instead of judging them", () => {
    const w = world({ A: [...A, ["z", [0, 0]], ["n", [Number.NaN, 1]], ["i", [Infinity, 0]]], B });
    const r = findOverlaps({ sections: [sec("A"), sec("B")], ...w });
    expect(r.skipped.noVector).toBe(3);
    expect(r.strays).toEqual([]);
    expect(r.overlaps).toEqual([]);
  });

  it("returns the same findings whatever the input order", () => {
    const w = world({ A: [...A, ["s", [0.1, 1]]], B });
    const one = findOverlaps({ sections: [sec("A"), sec("B")], ...w });
    const rev = world({ B: [...B].reverse(), A: [["s", [0.1, 1]], ...[...A].reverse()] });
    const two = findOverlaps({ sections: [sec("B"), sec("A")], ...rev });
    expect(two).toEqual(one);
  });

  it("scans a wolfpack-sized domain (440 entries, 180 sections, 768 dims) well under a second", () => {
    let seed = 1;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296 - 0.5;
    const sections: OverlapSection[] = [];
    const spec: Record<string, [string, number[]][]> = {};
    for (let s = 0; s < 180; s++) {
      sections.push(sec(`s${String(s).padStart(3, "0")}`, "wolfpack", s % 10 === 9 ? `s${String(s - 1).padStart(3, "0")}` : null));
      spec[`s${String(s).padStart(3, "0")}`] = [];
    }
    for (let e = 0; e < 440; e++) {
      const s = `s${String(e % 180).padStart(3, "0")}`;
      spec[s].push([`e${e}`, Array.from({ length: 768 }, rnd)]);
    }
    const w = world(spec);
    const t0 = performance.now();
    findOverlaps({ sections, ...w, domain: "wolfpack" });
    const ms = performance.now() - t0;
    console.log(`findOverlaps 440 entries / 180 sections / 768d: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1000);
  });
});
