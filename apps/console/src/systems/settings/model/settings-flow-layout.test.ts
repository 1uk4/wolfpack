import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeText } from "./edge-text.ts";
import { CORE_SYSTEM_MAPS } from "@wolfpack/protocol";
import { estimateNodeSize, estimateLabelSize, layoutMap, type Box, type Pt } from "./flow-layout.ts";

const hitsRect = (a: Pt, b: Pt, r: Box): boolean =>
  Math.max(a.x, b.x) > r.x + 0.5 && Math.min(a.x, b.x) < r.x + r.w - 0.5 && Math.max(a.y, b.y) > r.y + 0.5 && Math.min(a.y, b.y) < r.y + r.h - 0.5;
const overlap = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const FLOW_MAPS = CORE_SYSTEM_MAPS.filter((m) => m.layout !== "stack");
for (const map of FLOW_MAPS) {
  test(`${map.id}: no edge crosses a node, no label overlaps a node or label, nothing is negative`, async () => {
    const out = await layoutMap(map);
    const byId = new Map(out.nodes.map((n) => [n.id, n]));
    out.edges.forEach((e, i) => {
      const def = map.edges[i]!;
      if (e.back) return;
      assert.ok(e.points.length >= 2, `edge ${i} has a route`);
      for (let k = 1; k < e.points.length; k++)
        for (const n of out.nodes) {
          if (n.id === def.from || n.id === def.to) continue;
          assert.ok(!hitsRect(e.points[k - 1]!, e.points[k]!, n), `edge ${def.from}>${def.to} crosses ${n.id}`);
        }
      for (const p of e.points) assert.ok(p.x >= 0 && p.y >= 0, `edge ${i} point ${p.x},${p.y}`);
    });
    const labels = out.edges.flatMap((e, i) => (e.label ? [{ i, b: e.label }] : []));
    for (const l of labels) {
      assert.ok(l.b.x >= 0 && l.b.y >= 0, `label ${l.i} at ${l.b.x},${l.b.y}`);
      for (const n of byId.values()) assert.ok(!overlap(l.b, n), `label ${map.edges[l.i]!.from}>${map.edges[l.i]!.to} overlaps ${n.id}`);
      for (const o of labels) if (o.i < l.i) assert.ok(!overlap(l.b, o.b), `labels ${o.i} and ${l.i} overlap`);
    }
    for (const n of out.nodes) assert.ok(n.x >= 0 && n.y >= 0);
  });
}

test("triggers sit left of every other node and stores right of the nodes that write to them", async () => {
  const map = CORE_SYSTEM_MAPS.find((m) => m.id === "kb-curator")!;
  const out = await layoutMap(map);
  const x = (id: string): number => out.nodes.find((n) => n.id === id)!.x;
  for (const t of map.triggers) for (const n of out.nodes) assert.ok(x(t.id) <= n.x, `${t.id} before ${n.id}`);
  for (const st of map.stores) for (const n of out.nodes) assert.ok(x(st.id) >= n.x, `${st.id} after ${n.id}`);
});

test("every core map is compact: at most 1300px wide (the long kb-curator chain excepted; stack maps are not drawn as a flow)", async () => {
  for (const m of FLOW_MAPS) {
    if (m.id === "kb-curator") continue;
    const out = await layoutMap(m);
    assert.ok(out.width <= 1300, `${m.id} is ${Math.round(out.width)}px`);
  }
});

test("sub-agents reads left to right: Parent, Spawn, Instructions, Sub-agent, Delivery", async () => {
  const out = await layoutMap(CORE_SYSTEM_MAPS.find((m) => m.id === "sub-agents")!);
  const x = (id: string): number => out.nodes.find((n) => n.id === id)!.x;
  assert.ok(
    x("parent") < x("spawn") &&
      x("spawn") < x("delivery.subagent-child-instructions") &&
      x("delivery.subagent-child-instructions") < x("sub-agent") &&
      x("sub-agent") < x("delivery.subagent-completed"),
  );
  assert.ok(out.width <= 1150, `${out.width}`);
});

test("no edge label is shortened: every chip is wide enough for its longest word and tall enough for its wrapped lines", async () => {
  for (const m of FLOW_MAPS) {
    const out = await layoutMap(m);
    out.edges.forEach((e, i) => {
      if (!e.label) return;
      const text = edgeText(m, m.edges[i]!);
      const need = estimateLabelSize(text);
      assert.ok(e.label.w >= need.w - 0.5 && e.label.h >= need.h - 0.5, `${m.id}: "${text}" is ${e.label.w}x${e.label.h}, needs ${need.w}x${need.h}`);
      assert.ok(e.label.w >= Math.max(...text.split(/\s+/).map((t) => t.length)) * 5.8, `${m.id}: "${text}" narrower than its longest word`);
    });
  }
});

test("a card's size grows with its subtitle, so a three-line trigger gets room for all three lines", () => {
  const short = estimateNodeSize({ label: "Work happens", sub: "bound", kind: "trigger" });
  const long = estimateNodeSize({
    label: "Work happens on a bound item",
    sub: "An item is claimed, then everything the wolf does is logged against it",
    kind: "trigger",
  });
  assert.ok(long.h >= short.h + 3 * 16, `${short.h} vs ${long.h}`);
});

test("a back edge is only an edge whose target is drawn left of its source", async () => {
  for (const m of FLOW_MAPS) {
    const out = await layoutMap(m);
    const x = (id: string): number => out.nodes.find((n) => n.id === id)!.x;
    out.edges.forEach((e, i) => {
      if (e.back) assert.ok(x(m.edges[i]!.to) < x(m.edges[i]!.from) + 128, `${m.id}: ${m.edges[i]!.from}>${m.edges[i]!.to} is forward`);
    });
  }
});
