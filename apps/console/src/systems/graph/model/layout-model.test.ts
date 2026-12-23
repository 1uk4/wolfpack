/** The graph layout engine: the shared force simulation and the incremental settle around stored positions. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as layoutBarrel from "./layout.ts";
import { createGraphSimulation, incrementalLayout, subtreeLinkLength, type LayoutEdge, type LayoutNode } from "./layout.ts";
import type { Position } from "./geometry.ts";

const node = (id: string): { id: string } => ({ id });
const nodes = (ids: string[]): LayoutNode[] => ids.map((id, i) => ({ id, x: Math.cos(i) * 30, y: Math.sin(i) * 30 }));
const chain = (ids: string[]): LayoutEdge[] => ids.slice(1).map((id, i) => ({ from: ids[i]!, to: id }));
const run = (sim: { tick(n?: number): unknown }, ticks: number) => void sim.tick(ticks);
const span = (ps: Iterable<Position>) => {
  const xs = [...ps].map((p) => p.x);
  const ys = [...ps].map((p) => p.y);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
};
const mean = (ps: Position[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length });
const dist = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);

describe("layout barrel", () => {
  it("keeps every export name the console already imports", () => {
    const names = [
      "HOME_CLEAR_RADIUS",
      "CHARGE_STRENGTH",
      "LINK_DISTANCE",
      "LINK_STRENGTH",
      "INCREMENTAL_GRAVITY",
      "BOOTSTRAP_GRAVITY",
      "CLUSTER_PULL_STRENGTH",
      "GROUP_PULL_STRENGTH",
      "ALPHA_DECAY",
      "VELOCITY_DECAY",
      "DEFAULT_DEPTH_BASE_RADIUS",
      "RIM_SPACING",
      "WORK_LINK",
      "subtreeLinkLength",
      "createGraphSimulation",
      "incrementalLayout",
    ];
    assert.deepEqual(
      names.filter((name) => !(name in layoutBarrel)),
      [],
    );
  });
});

describe("incrementalLayout", () => {
  const ids = ["a", "b", "c", "d"];
  const ns = ids.map(node);
  const es = chain(ids);

  it("bootstraps deterministically from no stored positions", () => {
    const one = incrementalLayout(ns, es, new Map());
    const two = incrementalLayout(ns, es, new Map());
    assert.deepEqual([...one], [...two]);
    for (const [, p] of one) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.equal(one.size, 4);
  });

  it("settle output leaves no node on the home icon, even when stored positions sit on home", () => {
    const previous = new Map<string, Position>(ns.map((n, i) => [n.id, { x: i * 4, y: i * 2 }]));
    const out = incrementalLayout(ns, es, previous);
    const inside = [...out].filter(([, p]) => Math.hypot(p.x, p.y) <= 17).map(([id]) => id);
    assert.deepEqual(inside, []);
  });

  it("re-settling a settled layout barely moves it", () => {
    const tree = Array.from({ length: 31 }, (_, i) => `t${i}`);
    const treeNodes = tree.map(node);
    const treeEdges = tree.slice(1).map((id, i) => ({ from: tree[Math.floor(i / 2)]!, to: id }));
    const first = incrementalLayout(treeNodes, treeEdges, new Map());
    const again = incrementalLayout(treeNodes, treeEdges, first);
    const shift = Math.max(...tree.map((id) => dist(first.get(id)!, again.get(id)!)));
    assert.ok(shift < 0.1 * span(first.values()), `shift ${shift.toFixed(1)} of span ${span(first.values()).toFixed(1)}`);
  });

  it("a new neighbour lands near its cluster while anchored nodes stay within their span", () => {
    const first = incrementalLayout(ns, es, new Map());
    const grown = [...ns, node("e")];
    const out = incrementalLayout(grown, [...es, { from: "d", to: "e" }], first);
    const s = span(first.values());
    for (const id of ids)
      assert.ok(dist(first.get(id)!, out.get(id)!) < s, `${id} moved ${dist(first.get(id)!, out.get(id)!).toFixed(1)} of span ${s.toFixed(1)}`);
    assert.ok(dist(out.get("e")!, mean([...first.values()])) < 2 * s);
  });

  it("an orphan new node ends farther out than every core node", () => {
    const first = incrementalLayout(ns, es, new Map());
    const out = incrementalLayout([...ns, node("loner")], es, first);
    const r = (p: Position) => Math.hypot(p.x, p.y);
    assert.ok(r(out.get("loner")!) > Math.max(...ids.map((id) => r(out.get(id)!))));
  });
});

describe("subtreeLinkLength", () => {
  it("grows with the square root of the subtree and caps", () => {
    assert.ok(Math.abs(subtreeLinkLength(11) - 86.3) < 0.5);
  });
});

describe("createGraphSimulation forces", () => {
  it("per-link rest lengths pull a link to its own length", () => {
    const ids = ["a", "b", "c", "d"];
    const sim = createGraphSimulation(
      nodes(ids),
      [
        { from: "a", to: "b" },
        { from: "c", to: "d" },
      ],
      {
        linkLengths: new Map([
          ["a|b", 20],
          ["c|d", 120],
        ]),
        chargeStrength: 0,
        gravity: { x: 0, y: 0, strength: 0 },
      },
    );
    run(sim, 300);
    const at = (id: string) => sim.nodes().find((n) => n.id === id) as { x: number; y: number };
    assert.ok(dist(at("a"), at("b")) < 40, `short link ${dist(at("a"), at("b")).toFixed(1)}`);
    assert.ok(dist(at("c"), at("d")) > 90, `long link ${dist(at("c"), at("d")).toFixed(1)}`);
  });

  it("the cluster pull keeps clusters tighter", () => {
    const a = Array.from({ length: 8 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 8 }, (_, i) => `b${i}`);
    const spreadAround = (strength: number) => {
      const sim = createGraphSimulation(
        nodes([...a, ...b]).map((n, i) => ({ ...n, x: Math.cos(i * 2.4) * 60, y: Math.sin(i * 2.4) * 60 })),
        [...chain(a), ...chain(b)],
        {
          clusterPull: { clusters: [{ members: a }, { members: b }], strength },
        },
      );
      run(sim, 150);
      const ps = sim.nodes() as Array<{ id: string; x: number; y: number }>;
      const around = (ids: string[]) => {
        const members = ps.filter((n) => ids.includes(n.id));
        const c = mean(members);
        return members.reduce((s, p) => s + dist(p, c), 0) / members.length;
      };
      return (around(a) + around(b)) / 2;
    };
    assert.ok(spreadAround(0.15) < 0.8 * spreadAround(0), `${spreadAround(0.15).toFixed(1)} vs ${spreadAround(0).toFixed(1)}`);
  });

  it("is deterministic", () => {
    const out = () => {
      const sim = createGraphSimulation(nodes(["a", "b", "c"]), chain(["a", "b", "c"]));
      run(sim, 50);
      return JSON.stringify(sim.nodes().map((n) => [n.x, n.y]));
    };
    assert.equal(out(), out());
  });
});

describe("hierarchy depth anchoring (domain → section → entry → work)", () => {
  const depthsOf = (entries: [string, number][]) => new Map(entries);
  const tree = [
    { from: "dom", to: "sec" },
    { from: "sec", to: "ent" },
  ];

  it("vertical: deeper kinds land below their parents (domains on top)", () => {
    const sim = createGraphSimulation(nodes(["dom", "sec", "ent"]), tree, {
      depthAnchor: {
        mode: "vertical",
        strength: 1.2,
        spacing: 100,
        center: { x: 0, y: 0 },
        depths: depthsOf([
          ["dom", 0],
          ["sec", 1],
          ["ent", 2],
        ]),
      },
    });
    run(sim, 300);
    const y = (id: string) => sim.nodes().find((n) => n.id === id)!.y!;
    assert.ok(y("dom") < y("sec"), `domain (${y("dom").toFixed(0)}) above section (${y("sec").toFixed(0)})`);
    assert.ok(y("sec") < y("ent"), `section (${y("sec").toFixed(0)}) above entry (${y("ent").toFixed(0)})`);
    assert.ok(y("ent") - y("dom") > 100, "level separation is substantial");
  });

  it("radial: hierarchy depth becomes radius (domains at the center)", () => {
    const sim = createGraphSimulation(nodes(["dom", "sec", "ent"]), tree, {
      depthAnchor: {
        mode: "radial",
        strength: 1.2,
        spacing: 80,
        baseRadius: 100,
        center: { x: 0, y: 0 },
        depths: depthsOf([
          ["dom", 0],
          ["sec", 1],
          ["ent", 2],
        ]),
      },
    });
    run(sim, 300);
    const r = (id: string) => {
      const n = sim.nodes().find((m) => m.id === id)!;
      return Math.hypot(n.x!, n.y!);
    };
    assert.ok(r("dom") < r("sec"), `domain ring (${r("dom").toFixed(0)}) inside section (${r("sec").toFixed(0)})`);
    assert.ok(r("sec") < r("ent"), `section ring (${r("sec").toFixed(0)}) inside entry (${r("ent").toFixed(0)})`);
  });

  it("off (the default): the depth map is ignored", () => {
    const sim = createGraphSimulation(nodes(["a", "b"]), [{ from: "a", to: "b" }], {
      depthAnchor: {
        mode: "off",
        strength: 1,
        spacing: 100,
        depths: depthsOf([
          ["a", 0],
          ["b", 3],
        ]),
      },
    });
    run(sim, 100);
    const [a, b] = sim.nodes();
    assert.ok(Math.abs(a!.y! - b!.y!) < 200, "no row separation without a mode");
  });

  it("vertical: nodes outside the depth map are not anchored — free y, horizontal pole", () => {
    const ns: LayoutNode[] = [
      { id: "dom", x: 0, y: 0 },
      { id: "sec", x: 10, y: 0 },
      { id: "loner", x: 400, y: -80 },
    ];
    const sim = createGraphSimulation(ns, [{ from: "dom", to: "sec" }], {
      gravity: { x: 0, y: 300, strength: 0.3 },
      depthAnchor: {
        mode: "vertical",
        strength: 1.5,
        spacing: 120,
        center: { x: 0, y: 0 },
        depths: depthsOf([
          ["dom", 0],
          ["sec", 1],
        ]),
      },
    });
    run(sim, 400);
    const byId = new Map(sim.nodes().map((n) => [n.id, n]));
    assert.ok(Math.abs(byId.get("dom")!.y!) < 40, "the domain sits on the baseline");
    assert.ok(byId.get("sec")!.y! > 60, "the section drops a level");
    // Unanchored nodes keep the REGULAR pull (gravity on both axes).
    assert.ok(byId.get("loner")!.y! > 100, `the loner follows gravity on y (y=${byId.get("loner")!.y!.toFixed(0)})`);
  });

  it("incremental layout snaps stored nodes to the origin baseline, not the anchors' centroid", () => {
    const previous = new Map<string, Position>([
      ["old", { x: 300, y: 295 }],
      ["peer", { x: 360, y: 295 }],
    ]);
    const out = incrementalLayout(["old", "peer", "child"].map(node), [], previous, {
      depthAnchor: {
        mode: "vertical",
        strength: 0.6,
        spacing: 80,
        depths: depthsOf([
          ["old", 0],
          ["peer", 0],
          ["child", 1],
        ]),
      },
    });
    const old = out.get("old")!;
    const child = out.get("child")!;
    assert.ok(Math.abs(old.y) < 20, `old node snaps to the origin baseline (y=${old.y.toFixed(1)})`);
    assert.ok(child.y > old.y + 40, `child sits a level below (child=${child.y.toFixed(1)}, old=${old.y.toFixed(1)})`);
  });
});
