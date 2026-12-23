// TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { FACTORY_TUNING_DEFAULT } from "./factory-tuning.ts";
import { factoryDistances } from "./factory-readout.ts";
import { applyFactoryTuningLive, buildSim, createSimState, type SimNode } from "../views/canvas/sim-driver.ts";

describe("live factory tuning", () => {
  test("a change updates the running sim in place: same sim, gentle reheat, no node moved", () => {
    const nodes: SimNode[] = [
      { id: "dom:a", x: 0, y: 0 },
      { id: "fac:a", x: 100, y: 0 },
      { id: "facw:a", x: 200, y: 0 },
      { id: "sec:a-s", x: -150, y: 40 },
    ];
    const edges = [
      { from: "dom:a", to: "fac:a" },
      { from: "fac:a", to: "facw:a" },
      { from: "dom:a", to: "sec:a-s" },
    ];
    const s = createSimState({ onCommit: () => {} });
    buildSim(s, { nodes, edges });
    const sim = s.sim;
    const before = nodes.map((n) => [n.x, n.y]);
    type Link = { distance(): (l: unknown) => number; links(): unknown[] };
    const lf = s.sim!.force("link") as unknown as Link;
    const restBefore = lf.distance()(lf.links()[1]);
    applyFactoryTuningLive(s, { ...FACTORY_TUNING_DEFAULT, workLen: 2 });
    assert.equal(lf.distance()(lf.links()[1]), restBefore * 2);
    assert.equal(s.sim, sim);
    assert.deepEqual(
      nodes.map((n) => [n.x, n.y]),
      before,
    );
    assert.equal(s.active, true);
    assert.ok(s.sim!.alpha() >= 0.15 && s.sim!.alpha() <= 0.2);
  });
});

describe("factoryDistances", () => {
  test("reads the drawn Factory distances and the median first-level section distance from positions", () => {
    const pos = (id: string, x: number, y: number) => ({ id, x, y });
    const nodes = [
      pos("dom:a", 0, 0),
      pos("fac:a", 30, 40),
      pos("facw:a", 30, 140),
      pos("facs:a", 78, 40),
      pos("sec:a-1", 0, 10),
      pos("sec:a-2", 0, 20),
      pos("sec:a-3", 0, 90),
    ];
    const edges = [
      { from: "dom:a", to: "fac:a" },
      { from: "dom:a", to: "sec:a-1" },
      { from: "dom:a", to: "sec:a-2" },
      { from: "dom:a", to: "sec:a-3" },
    ];
    assert.deepEqual(factoryDistances(nodes, edges), { work: 100, workspace: 48, domain: 50, sectionMedian: 20 });
  });
});
