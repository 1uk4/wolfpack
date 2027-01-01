/** The live-sim driver: build, advance, settle, commit and tuning changes (no DOM). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  advanceSim,
  applyPhysicsTuning,
  beginDrag,
  buildSim,
  commitNow,
  createSimState,
  destroySim,
  endDrag,
  reheat,
  type SimInput,
  type SimNode,
} from "./sim-driver.ts";

function timers() {
  const pending: (() => void)[] = [];
  return {
    pending,
    set: (fn: () => void) => {
      pending.push(fn);
      return pending.length - 1;
    },
    clear: (h: unknown) => {
      pending[h as number] = () => {};
    },
    fire: () => pending.splice(0).forEach((f) => f()),
  };
}

function fixture(extra: Partial<SimInput> = {}) {
  const nodes: SimNode[] = [
    { id: "a", x: -200, y: 0 },
    { id: "b", x: 200, y: 0 },
    { id: "c", x: 0, y: 150 },
  ];
  const commits: Record<string, { x: number; y: number }>[] = [];
  const t = timers();
  const s = createSimState({ onCommit: (p) => commits.push({ ...p }), timers: t });
  const input: SimInput = { nodes, edges: [{ from: "a", to: "c" }], ...extra };
  return { s, nodes, input, commits, t };
}

describe("buildSim", () => {
  test("is inactive and parked at alpha 0.005, working on the given nodes in place", () => {
    const { s, nodes, input } = fixture();
    buildSim(s, input);
    assert.equal(s.active, false);
    assert.equal(s.sim!.alpha(), 0.005);
    reheat(s, 1);
    const before = nodes[0]!.x;
    advanceSim(s);
    assert.notEqual(nodes[0]!.x, before);
  });

  test("keeps pinned nodes across a rebuild", () => {
    const { s, nodes, input } = fixture();
    nodes[1]!.fx = 200;
    nodes[1]!.fy = 0;
    buildSim(s, input);
    buildSim(s, input);
    reheat(s, 1);
    for (let i = 0; i < 20; i++) advanceSim(s);
    assert.equal(nodes[1]!.x, 200);
    assert.equal(nodes[1]!.y, 0);
  });

  test("a rebuild during a settle carries the remaining heat over to one commit; a settled one stays parked", () => {
    const { s, input, commits, t } = fixture();
    buildSim(s, input);
    reheat(s, 1);
    let frames = 0;
    let heat = 1;
    while (s.active && frames < 500) {
      advanceSim(s);
      if (++frames % 10) continue;
      heat = s.sim!.alpha();
      buildSim(s, input);
      assert.equal(s.sim!.alpha(), heat);
    }
    t.fire();
    assert.ok(frames > 90 && frames < 120, `one settle's worth of frames (${frames})`);
    assert.equal(commits.length, 1);
    buildSim(s, input);
    assert.equal(s.active, false);
    assert.equal(s.sim!.alpha(), 0.005);
  });

  test("dependency springs draw two unlinked nodes together", () => {
    const gap = (springs: boolean) => {
      const f = fixture({ edges: [], depSprings: springs ? [{ from: "a", to: "b" }] : [] });
      buildSim(f.s, f.input);
      reheat(f.s, 1);
      for (let i = 0; i < 60; i++) advanceSim(f.s);
      return Math.abs(f.nodes[0]!.x! - f.nodes[1]!.x!);
    };
    assert.ok(gap(true) < gap(false));
  });
});

describe("advanceSim", () => {
  test("does nothing while inactive", () => {
    const { s, nodes, input } = fixture();
    buildSim(s, input);
    const x = nodes[0]!.x;
    assert.equal(advanceSim(s), false);
    assert.equal(nodes[0]!.x, x);
    assert.equal(s.geoVersion, 0);
  });

  test("ticks once per call while active and bumps the geometry version", () => {
    const { s, input } = fixture();
    buildSim(s, input);
    reheat(s, 1);
    const v = s.geoVersion;
    assert.equal(advanceSim(s), true);
    assert.equal(s.geoVersion, v + 1);
  });

  test("goes inactive below alpha 0.005 and schedules the commit", () => {
    const { s, input, t } = fixture();
    buildSim(s, input);
    reheat(s, 0.006);
    for (let i = 0; i < 100 && s.active; i++) advanceSim(s);
    assert.equal(s.active, false);
    assert.equal(s.commit.pending(), true);
    assert.equal(t.pending.length, 1);
  });

  test("stays active while a drag holds the alpha target", () => {
    const { s, input } = fixture();
    buildSim(s, input);
    beginDrag(s);
    for (let i = 0; i < 200; i++) advanceSim(s);
    assert.equal(s.active, true);
    assert.ok(s.sim!.alpha() > 0.2);
    endDrag(s, true);
    assert.equal(s.sim!.alphaTarget(), 0);
    assert.equal(s.dragging, false);
  });
});

describe("commit", () => {
  test("sends every position 250 ms after settle, but only if something moved", () => {
    const { s, input, commits, t } = fixture();
    buildSim(s, input);
    commitNow(s);
    assert.equal(commits.length, 0);
    reheat(s, 0.006);
    for (let i = 0; i < 100 && s.active; i++) advanceSim(s);
    t.fire();
    assert.equal(commits.length, 1);
    assert.deepEqual(Object.keys(commits[0]!).sort(), ["a", "b", "c"]);
    commitNow(s);
    assert.equal(commits.length, 1);
  });

  test("a new drag cancels a waiting commit", () => {
    const { s, input, commits, t } = fixture();
    buildSim(s, input);
    reheat(s, 0.006);
    for (let i = 0; i < 100 && s.active; i++) advanceSim(s);
    beginDrag(s);
    t.fire();
    assert.equal(commits.length, 0);
  });
});

describe("rebuild and teardown", () => {
  test("a rebuild in the middle of a drag keeps ticking", () => {
    const { s, input } = fixture();
    buildSim(s, input);
    beginDrag(s);
    buildSim(s, input);
    assert.equal(s.active, true);
    assert.equal(s.sim!.alphaTarget(), 0.3);
  });

  test("destroying sends a waiting rest state once and stops the sim", () => {
    const { s, input, commits, t } = fixture();
    buildSim(s, input);
    reheat(s, 0.006);
    for (let i = 0; i < 100 && s.active; i++) advanceSim(s);
    destroySim(s);
    assert.equal(commits.length, 1);
    t.fire();
    assert.equal(commits.length, 1);
    assert.equal(s.active, false);
  });

  test("a drag then settle sends one commit with the dragged node where it was dropped", () => {
    const { s, nodes, input, commits, t } = fixture();
    buildSim(s, input);
    beginDrag(s);
    nodes[0]!.fx = 500;
    nodes[0]!.fy = 0;
    for (let i = 0; i < 5; i++) advanceSim(s);
    nodes[0]!.fx = null;
    nodes[0]!.fy = null;
    endDrag(s, true);
    for (let i = 0; i < 300 && s.active; i++) advanceSim(s);
    t.fire();
    assert.equal(commits.length, 1);
    assert.ok(commits[0]!.a!.x > 0, "the node moved toward where it was dropped");
  });
});

describe("physics tuning", () => {
  test("an equal tuning does nothing; a changed one rebuilds, sets alpha 1 and activates", () => {
    const { s, input } = fixture();
    buildSim(s, input);
    let rebuilds = 0;
    const rebuild = () => {
      rebuilds++;
      buildSim(s, input);
    };
    applyPhysicsTuning(s, {}, rebuild);
    applyPhysicsTuning(s, { gravity: 0.12 }, rebuild);
    assert.equal(rebuilds, 0);
    assert.equal(s.active, false);
    applyPhysicsTuning(s, { gravity: 0.3 }, rebuild);
    assert.equal(rebuilds, 1);
    assert.equal(s.sim!.alpha(), 1);
    assert.equal(s.active, true);
    assert.equal(s.tuning.gravity, 0.3);
    applyPhysicsTuning(s, { gravity: 0.3 }, rebuild);
    assert.equal(rebuilds, 1);
  });
});
