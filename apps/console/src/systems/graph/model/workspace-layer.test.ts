import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { subtreeLinkLength } from "./layout-constants.ts";
import { sanitizePositions } from "./graph-persistence.ts";
import { branchOffsets, layerGoals, WorkspaceLayer, subtreeSizes } from "./live/workspace-layer.ts";
import { type WsTreeRef } from "./live/workspace-pull.ts";

const A = "br:ws:acme:feat/a";
const B = "br:ws:acme:feat/a--sub";
const C = "br:ws:acme:feat/c";
const tree: WsTreeRef = {
  id: "ws:acme",
  members: ["facs:acme", A, B, C],
  branches: [
    { node: A, branch: "feat/a", parent: "facs:acme", thread: null },
    { node: B, branch: "feat/a--sub", parent: A, thread: null },
    { node: C, branch: "feat/c", parent: "facs:acme", thread: null },
  ],
};
const FAC = { x: 100, y: 50 };
const settle = (layer: WorkspaceLayer, held: (id: string) => { x: number; y: number } | null = () => null, secs = 8) => {
  for (let i = 0; i < secs * 60; i++) layer.step([tree], () => FAC, held, 1 / 60, false);
};

describe("the Workspace layer", () => {
  it("aims each branch at its parent's position plus its laid-out offset, and the Workspace at a slot beside its Factory", () => {
    const parent = { x: 300, y: -20 };
    const off = branchOffsets(tree);
    const goals = layerGoals(tree, FAC, (id) => (id === A ? parent : undefined), new Map(), 4);
    const b = goals.get(B)!;
    assert.ok(Math.abs(b.x - (parent.x + off.get(B)!.x)) < 1e-9 && Math.abs(b.y - (parent.y + off.get(B)!.y)) < 1e-9);
    const ws = goals.get("facs:acme")!;
    assert.ok(Math.abs(Math.hypot(ws.x - FAC.x, ws.y - FAC.y) - subtreeLinkLength(3)) < 1e-9);
    const pts = [...goals].filter(([id]) => id !== "facs:acme").map(([, p]) => p);
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) assert.ok(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y) >= 2 * 4 * 1.1 - 1e-6);
  });

  it("floats to its goals, follows a held node, and floats back after release (reporting the id to save)", () => {
    const layer = new WorkspaceLayer();
    settle(layer);
    const home = layer.pos(C)!;
    const goal = layerGoals(tree, FAC, (id) => layer.pos(id)).get(C)!;
    assert.ok(Math.hypot(home.x - goal.x, home.y - goal.y) < 0.1);
    const drop = { x: home.x + 200, y: home.y - 150 };
    settle(layer, (id) => (id === C ? drop : null), 1);
    assert.deepEqual(layer.pos(C), drop);
    assert.equal(layer.body(C)!.pinned, true);
    const released = layer.step(
      [tree],
      () => FAC,
      () => null,
      1 / 60,
      false,
    );
    assert.deepEqual(released, [C]);
    settle(layer);
    const back = layer.pos(C)!;
    assert.ok(Math.hypot(back.x - home.x, back.y - home.y) < 0.5);
  });

  it("balances every node between what pulls it: idle branches stay by their parent, worked ones end between parent and agent", () => {
    const ids = Array.from({ length: 8 }, (_, i) => `br:ws:acme:feat/b${i}`);
    const big: WsTreeRef = {
      id: "ws:acme",
      members: ["facs:acme", ...ids],
      branches: ids.map((node, i) => ({ node, branch: `feat/b${i}`, parent: "facs:acme", thread: null })),
    };
    const worked = new Map([
      [ids[2]!, [{ x: 900, y: -700 }]],
      [
        ids[5]!,
        [
          { x: -800, y: 600 },
          { x: -600, y: 800 },
        ],
      ],
    ]);
    const layer = new WorkspaceLayer();
    for (let i = 0; i < 600; i++)
      layer.step(
        [big],
        () => FAC,
        () => null,
        1 / 60,
        false,
        worked,
      );
    const ws = layer.pos("facs:acme")!;
    const slot = Math.hypot(ws.x - FAC.x, ws.y - FAC.y);
    for (const id of ids) {
      const p = layer.pos(id)!;
      const agent = worked.get(id);
      if (!agent) {
        // idle: within one tree spacing of its parent, however far the agents are
        assert.ok(Math.hypot(p.x - ws.x, p.y - ws.y) <= subtreeLinkLength(0) + 1, `${id} ${Math.round(Math.hypot(p.x - ws.x, p.y - ws.y))} from its parent`);
        continue;
      }
      // worked: on the segment from its parent's final position to its agent
      const to = { x: agent.reduce((a, q) => a + q.x, 0) / agent.length, y: agent.reduce((a, q) => a + q.y, 0) / agent.length };
      const seg = { x: to.x - ws.x, y: to.y - ws.y };
      const t = ((p.x - ws.x) * seg.x + (p.y - ws.y) * seg.y) / (seg.x ** 2 + seg.y ** 2);
      assert.ok(t >= 0 && t <= 1, `${id} at t=${t.toFixed(2)}`);
      assert.ok(Math.abs((p.x - ws.x) * seg.y - (p.y - ws.y) * seg.x) / Math.hypot(seg.x, seg.y) < 1, `${id} is off the segment`);
    }
    // The Workspace leans toward its worked children but stays between its Factory slot and them: nothing is flung to the edge.
    assert.ok(slot < subtreeLinkLength(8) + 1000);
    assert.ok(Math.hypot(ws.x - FAC.x, ws.y - FAC.y) <= Math.max(...[...worked.values()].map((a) => Math.hypot(a[0]!.x - FAC.x, a[0]!.y - FAC.y))));
  });

  it("starts a saved node at its saved point and floats it from there to its goal, like a wolf", () => {
    const saved = { x: 900, y: -700 };
    const layer = new WorkspaceLayer();
    layer.seed(new Map([[C, saved]]));
    layer.step(
      [tree],
      () => FAC,
      () => null,
      1 / 60,
      false,
    );
    const first = layer.pos(C)!;
    assert.ok(Math.hypot(first.x - saved.x, first.y - saved.y) < 30, "the body starts at the saved point");
    const goal = layerGoals(tree, FAC, (id) => layer.pos(id)).get(C)!;
    assert.ok(Math.hypot(first.x - goal.x, first.y - goal.y) > 500, "not at the goal");
    settle(layer);
    const end = layer.pos(C)!;
    assert.ok(Math.hypot(end.x - goal.x, end.y - goal.y) < 1);
  });

  it("derives distances from subtree weight: more branches sit further from the Factory, a big subtree steps further than a leaf", () => {
    const mk = (n: number): WsTreeRef => {
      const ids = Array.from({ length: n }, (_, i) => `br:ws:acme:b${i}`);
      return { id: "ws:acme", members: ["facs:acme", ...ids], branches: ids.map((node, i) => ({ node, branch: `b${i}`, parent: "facs:acme", thread: null })) };
    };
    const dist = (t: WsTreeRef) => {
      const g = layerGoals(t, FAC, () => undefined).get("facs:acme")!;
      return Math.hypot(g.x - FAC.x, g.y - FAC.y);
    };
    assert.ok(dist(mk(2)) < dist(mk(30)));
    assert.equal(subtreeSizes(tree).get(A), 1);
    const off = branchOffsets(tree);
    assert.ok(Math.hypot(off.get(A)!.x, off.get(A)!.y) > Math.hypot(off.get(C)!.x, off.get(C)!.y));
  });

  it("saves workspace nodes under their own ids", () => {
    assert.deepEqual(sanitizePositions({ "facs:acme": { x: 1, y: 2 }, [A]: { x: 3, y: 4 } }), { "facs:acme": { x: 1, y: 2 }, [A]: { x: 3, y: 4 } });
  });
});
