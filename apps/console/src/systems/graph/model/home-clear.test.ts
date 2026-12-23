/** settleAroundHome: home is a soft repeller at its REAL draw position (bbox centre, not the origin); nothing is projected or flattened. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { homeClearRadius, settleAroundHome } from "./home-repel.ts";

const ICON_WORLD = 17; // icon radius in world units at k = 1

describe("settleAroundHome", () => {
  it("leaves no node on top of an off-origin home, including coincident ones, and keeps pinned and far nodes put", () => {
    const home = { x: 300, y: -200 };
    const nodes = [
      { id: "on", x: 300, y: -200 },
      { id: "on2", x: 300, y: -200 },
      { id: "near", x: 305, y: -195 },
      { id: "mid", x: 330, y: -200 },
      { id: "far", x: 900, y: 900 },
      { id: "pin", x: 305, y: -200, fx: 305, fy: -200 },
    ];
    const moved = settleAroundHome(nodes, home, 70);
    const onTop = nodes.filter((n) => n.id !== "pin" && Math.hypot(n.x - home.x, n.y - home.y) <= ICON_WORLD).map((n) => n.id);
    assert.deepEqual(onTop, []);
    assert.equal(moved, true);
    assert.deepEqual([nodes[4]!.x, nodes[4]!.y], [900, 900]);
    assert.deepEqual([nodes[5]!.x, nodes[5]!.y], [305, -200]);
  });

  it("bends a cluster that straddles home without flattening it: pairwise distances stay within 30%", () => {
    const home = { x: 0, y: 0 };
    // A ring of 8 nodes (radius 15) whose centre sits 45 from home, so part of it is inside the soft radius 70.
    const nodes = Array.from({ length: 8 }, (_, i) => ({
      id: `c${i}`,
      x: 45 + 15 * Math.cos((i * Math.PI) / 4),
      y: 15 * Math.sin((i * Math.PI) / 4),
    }));
    const before = nodes.map((n) => ({ x: n.x, y: n.y }));
    settleAroundHome(nodes, home, 70);
    let worst = 0;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const d0 = Math.hypot(before[i]!.x - before[j]!.x, before[i]!.y - before[j]!.y);
        const d1 = Math.hypot(nodes[i]!.x - nodes[j]!.x, nodes[i]!.y - nodes[j]!.y);
        worst = Math.max(worst, Math.abs(d1 - d0) / d0);
      }
    }
    assert.ok(worst < 0.3, `worst pairwise change ${worst}`);
  });

  it("the soft radius grows when zoomed out so the icon keeps a visible gap", () => {
    assert.equal(homeClearRadius(0.2), 410);
    assert.equal(homeClearRadius(5), 110);
  });
});
