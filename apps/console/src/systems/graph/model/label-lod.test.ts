import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildLabelTree, chooseLabels, effectiveZoom, labelTop, parentChain, type LabelCandidate } from "./label-lod.ts";

const cand = (id: string, level: 0 | 1 | 2 | 3 | 4, sx: number, sy: number, size = 0): LabelCandidate => ({ id, level, size, sx, sy, below: 0, widthEm: 6 });
const view = { width: 1000, height: 800 };

describe("label levels from depth", () => {
  const kids = Array.from({ length: 12 }, (_, i) => `k${i}`);
  const all = ["dom", "bigSec", "sec", "deep", "leaf", "leaf2", "e1", ...kids];
  const edges = [
    { from: "dom", to: "bigSec" },
    { from: "dom", to: "sec" },
    { from: "sec", to: "deep" },
    { from: "deep", to: "leaf" },
    { from: "dom", to: "leaf2" },
    { from: "bigSec", to: "e1" },
    ...kids.map((k) => ({ from: "bigSec", to: k })),
  ];
  const depths = new Map<string, number>([
    ["dom", 0],
    ["bigSec", 1],
    ["sec", 1],
    ["deep", 2],
    ["leaf", 3],
    ["leaf2", 1],
    ["e1", 2],
    ...kids.map((k) => [k, 2] as [string, number]),
  ]);
  const tree = buildLabelTree(all, edges, depths);

  it("tiers by depth: domain, top section (however big), deeper section, entries (work-wolfpack-1ZTIbTb)", () => {
    assert.equal(tree.get("dom")!.level, 1);
    assert.equal(tree.get("bigSec")!.level, 2); // 12+ children no longer promotes it to the domain tier
    assert.equal(tree.get("sec")!.level, 2);
    assert.equal(tree.get("deep")!.level, 3);
    assert.equal(tree.get("leaf")!.level, 4);
    assert.equal(tree.get("leaf2")!.level, 4); // a childless depth-1 node is still an entry
  });

  it("builds the parent chain for hover", () => {
    assert.deepEqual(parentChain("leaf", tree), ["leaf", "deep", "sec", "dom"]);
  });
});

describe("zoom reveals one level at a time", () => {
  const cs = [cand("g", 0, 100, 100), cand("d", 1, 300, 100), cand("s", 2, 500, 100), cand("x", 3, 600, 100), cand("l", 4, 700, 100)];
  const at = (z: number) => [...chooseLabels(cs, { ...view, ze: effectiveZoom(z, 0.5) })].sort();

  it("zoomed out (the fitted view) shows only groups and domains; zoom in adds top sections, deeper sections, then entries", () => {
    assert.deepEqual(at(1), ["d", "g"]);
    assert.deepEqual(at(1.5), ["d", "s"]);
    assert.deepEqual(at(2.5), ["d", "s", "x"]);
    assert.deepEqual(at(4), ["d", "l", "s", "x"]);
  });

  it("a higher Labels-until-zoom setting reveals labels sooner", () => {
    assert.deepEqual([...chooseLabels(cs, { ...view, ze: effectiveZoom(1, 1.5) })].sort(), ["d", "s", "x"]);
  });
});

describe("collisions", () => {
  it("the higher level wins an overlap and the lower hides", () => {
    const cs = [cand("leaf", 4, 500, 400), cand("dom", 1, 505, 402), cand("far", 4, 100, 100)];
    assert.deepEqual([...chooseLabels(cs, { ...view, ze: 5 })].sort(), ["dom", "far"]);
  });

  it("at the same level the bigger parent wins", () => {
    const cs = [cand("small", 2, 500, 400, 3), cand("large", 2, 502, 400, 20)];
    assert.deepEqual([...chooseLabels(cs, { ...view, ze: 5 })], ["large"]);
  });

  it("forced (hovered) labels show even when hidden by zoom or overlap", () => {
    const cs = [cand("dom", 1, 500, 400), cand("leaf", 4, 500, 400)];
    const got = chooseLabels(cs, { ...view, ze: 1, forced: new Set(["leaf", "dom"]) });
    assert.deepEqual([...got].sort(), ["dom", "leaf"]);
  });
});

describe("label anchor", () => {
  it("centres a title on its anchor and hangs a node label below its disc, one formula for the collision rect and the draw", () => {
    assert.equal(labelTop(100, 0, 20), 87.5);
    assert.equal(labelTop(100, 6, 20), 106);
  });
});

describe("wolf badges are obstacles (work-wolfpack-1Djd6IR)", () => {
  it("a label overlapping a badge hides unless it is hovered or selected", () => {
    const cs = [cand("under", 4, 500, 400), cand("clear", 4, 100, 100)];
    const obstacles = [{ sx: 505, sy: 400, r: 14 }];
    assert.deepEqual([...chooseLabels(cs, { ...view, ze: 5, obstacles })], ["clear"]);
    assert.deepEqual([...chooseLabels(cs, { ...view, ze: 5, obstacles, forced: new Set(["under"]) })].sort(), ["clear", "under"]);
  });
});

describe("domains outrank sections (work-wolfpack-Wu0RH2z)", () => {
  it("a domain label beats a bigger level-1 section in a collision", () => {
    const cs: LabelCandidate[] = [cand("sec", 1, 500, 400, 40), { ...cand("dom", 1, 505, 402, 3), domain: true }];
    assert.deepEqual([...chooseLabels(cs, { ...view, ze: 1 })], ["dom"]);
  });

  it("marks domains only", () => {
    const t = buildLabelTree(
      ["dom", "sec", "e"],
      [
        { from: "dom", to: "sec" },
        { from: "sec", to: "e" },
      ],
      new Map([
        ["dom", 0],
        ["sec", 1],
        ["e", 2],
      ]),
    );
    assert.equal(t.get("dom")!.domain, true);
    assert.equal(t.get("sec")!.domain, false);
  });
});

describe("section labels appear by depth (sectionDepthStep)", () => {
  const sec = (id: string, sectionLevel: number, sx: number): LabelCandidate => ({ ...cand(id, sectionLevel === 1 ? 2 : 3, sx, 100), sectionLevel });
  const cs = [sec("s1", 1, 100), sec("s2", 2, 400), sec("s3", 3, 700)];
  const at = (ze: number, depthStep?: number) => [...chooseLabels(cs, { ...view, ze, ...(depthStep === undefined ? {} : { depthStep }) })].sort();

  it("computes the section level as the distance below the domain", () => {
    const t = buildLabelTree(
      ["dom", "a", "b", "e"],
      [
        { from: "dom", to: "a" },
        { from: "a", to: "b" },
        { from: "b", to: "e" },
      ],
      new Map([
        ["dom", 0],
        ["a", 1],
        ["b", 2],
        ["e", 3],
      ]),
    );
    assert.equal(t.get("a")!.sectionLevel, 1);
    assert.equal(t.get("b")!.sectionLevel, 2);
  });

  it("shows depth-1 sections where depth-2 sections are still hidden", () => {
    assert.deepEqual(at(1.5, 1.6), ["s1"]); // 1.4 <= 1.5 < 1.4*1.6
  });

  it("the step setting moves the threshold of deeper levels", () => {
    assert.deepEqual(at(2.3, 1.6), ["s1", "s2"]); // 1.4*1.6 = 2.24; s3 at 3.584
    assert.deepEqual(at(2.3, 2), ["s1"]); // s2 at 2.8
    assert.deepEqual(at(3.7, 1.6), ["s1", "s2", "s3"]);
  });

  it("step 1 shows every section level together", () => {
    assert.deepEqual(at(1.5, 1), ["s1", "s2", "s3"]);
  });

  it("an entry never shows before its parent section (default step)", () => {
    const deep = [sec("s3", 3, 300), { ...cand("e3", 4, 600, 100), sectionLevel: 4 }]; // e3 is an entry of the depth-3 section
    const shown = (ze: number) => [...chooseLabels(deep, { ...view, ze })].sort();
    assert.deepEqual(shown(3.4), []); // s3 appears at 1.4*1.6^2 = 3.584; the entry alone would show from 3.2
    assert.deepEqual(shown(3.7), ["s3"]); // the entry waits one more step: 5.73
    assert.deepEqual(shown(5.8), ["e3", "s3"]);
  });
});

describe("section levels on the real /v1/kb/graph shape", () => {
  // Trimmed from the live payload: the hub gives EVERY section depth 1 (per kind), nesting comes only from sec -> sec hierarchy edges.
  const g = JSON.parse(readFileSync(new URL("../__fixtures__/kb-graph-section-chain.json", import.meta.url), "utf8")) as {
    nodes: { id: string; depth: number }[];
    edges: { source: string; target: string }[];
  };
  it("nests sections by their hierarchy edges although the hub reports depth 1 for all", () => {
    const t = buildLabelTree(
      g.nodes.map((n) => n.id),
      g.edges.map((e) => ({ from: e.source, to: e.target })),
      new Map(g.nodes.map((n) => [n.id, n.depth])),
    );
    assert.equal(t.get("sec:sec-acme-SecCc03")!.sectionLevel, 1);
    assert.equal(t.get("sec:sec-acme-SecBb02")!.sectionLevel, 2);
    assert.equal(t.get("sec:sec-acme-SecAa01")!.sectionLevel, 3);
  });
});
