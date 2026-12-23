/** Pointer input of the graph map: picking, press/drag/click, pan, pinch, wheel, hover and the overlay hand-off (no DOM). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createCameraState, setTransform, worldToScreen } from "./camera-engine.ts";
import { createHover } from "./frame-loop.ts";
import { CLICK_SLOP, createPointerInput, PICK_PAD, pickNode, type PinNode, type PointerDeps, type PointerLike } from "./pointer-input.ts";
import { buildSim, createSimState } from "./sim-driver.ts";

type Hit = { item: { kind: string; key: string; nodeId?: string } };

function rig(over: { overlay?: Hit | null; group?: { id: string } | null; den?: { x: number; y: number } } = {}) {
  const nodes: PinNode[] = [
    { id: "a", label: "A", x: 10, y: 10 },
    { id: "b", label: "B", x: 100, y: 100 },
  ];
  const log = {
    select: [] as [string, { x: number; y: number }][],
    stage: 0,
    dbl: [] as string[],
    overlaySel: [] as string[],
    overlayHover: [] as (string | null)[],
    cursor: "default",
    zoomedTo: [] as string[],
    captured: 0,
    dirty: 0,
    den: [] as string[],
  };
  const camera = createCameraState({ markDirty: () => log.dirty++ });
  camera.w = 500;
  camera.h = 400;
  const sim = createSimState({ onCommit: () => {} });
  buildSim(sim, { nodes, edges: [] });
  const hover = createHover<PinNode>();
  const deps: PointerDeps = {
    camera,
    sim,
    hover,
    markDirty: () => log.dirty++,
    nodes: () => nodes,
    visible: () => null,
    radiusOf: () => 3,
    callbacks: {
      onSelect: (id, pos) => log.select.push([id, pos]),
      onStageClick: () => log.stage++,
      onNodeDoubleClick: (id) => log.dbl.push(id),
      onOverlaySelect: (hit) => log.overlaySel.push(hit.item.key),
      onCommit: () => {},
    },
    overlayHit: () => (over.overlay ?? null) as never,
    setOverlayHover: (hit) => log.overlayHover.push(hit ? (hit as Hit).item.key : null),
    denHit: (pos) => !!over.den && Math.hypot(pos.x - over.den.x, pos.y - over.den.y) < 10,
    denDragTo: (x, y) => log.den.push(`drag ${Math.round(x)},${Math.round(y)}`),
    denDrop: () => log.den.push("drop"),
    denUnpin: () => (log.den.push("unpin"), true),
    groupAt: () => over.group ?? null,
    zoomToGroup: (id) => log.zoomedTo.push(id),
    rect: () => ({ left: 0, top: 0 }),
    setCursor: (c) => (log.cursor = c),
    capture: () => log.captured++,
    release: () => log.captured--,
  };
  const input = createPointerInput(deps);
  const ev = (x: number, y: number, extra: Partial<PointerLike> = {}): PointerLike => ({
    clientX: x,
    clientY: y,
    pointerType: "mouse",
    pointerId: 1,
    button: 0,
    preventDefault: () => {},
    ...extra,
  });
  return { nodes, log, camera, sim, hover, input, ev };
}

describe("pickNode", () => {
  const nodes: PinNode[] = [
    { id: "a", label: "", x: 10, y: 10 },
    { id: "b", label: "", x: 10, y: 10 },
    { id: "hidden", label: "", x: 50, y: 50 },
  ];
  const t = { k: 2, x: 0, y: 0 };

  test("picks a pulled node where it is drawn, not at rest", () => {
    const shift = (id: string) => (id === "a" ? { x: 100, y: 0 } : undefined);
    assert.equal(pickNode(nodes, new Set(["a"]), () => 3, t, 220, 20, shift)?.id, "a"); // drawn at world (110, 10)
    assert.equal(
      pickNode(nodes, new Set(["a"]), () => 3, t, 20, 20, shift),
      null,
    ); // its rest spot is empty now
  });

  test("scores from the disc edge in screen px and picks under the pad", () => {
    // pointer 12 screen px from node a's centre: 6 world − radius 3 = 3 world = 6 px < PICK_PAD
    assert.equal(pickNode(nodes, null, () => 3, t, 32, 20)?.id, "a");
    // 20 px from the centre: (10 − 3) · 2 = 14 px, over the pad
    assert.equal(
      pickNode(nodes, null, () => 3, t, 40, 20),
      null,
    );
    assert.equal(PICK_PAD, 10);
  });

  test("a tie goes to the first node, and route-hidden nodes are skipped", () => {
    assert.equal(pickNode(nodes, null, () => 3, t, 20, 20)?.id, "a");
    assert.equal(pickNode(nodes, new Set(["b"]), () => 3, t, 20, 20)?.id, "b");
    assert.equal(
      pickNode(nodes, new Set(["a", "b"]), () => 3, t, 100, 100),
      null,
    );
  });
});

describe("node press", () => {
  test("pins the node and shows the grabbing cursor, without reheating", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(10, 10));
    assert.equal(r.nodes[0]!.fx, 10);
    assert.equal(r.nodes[0]!.fy, 10);
    assert.equal(r.log.cursor, "grabbing");
    assert.equal(r.sim.active, false);
    assert.equal(r.sim.sim!.alphaTarget(), 0);
  });

  test("a 3 px move is a click: unpins and selects at the node's screen position", () => {
    const r = rig();
    setTransform(r.camera, { k: 2, x: 5, y: 7 });
    r.input.onPointerDown(r.ev(25, 27));
    r.input.onPointerMove(r.ev(28, 27));
    r.input.onPointerUp(r.ev(28, 27));
    assert.deepEqual(r.log.select, [["a", { x: 25, y: 27 }]]);
    assert.equal(r.nodes[0]!.fx, null);
    assert.equal(r.sim.dragging, false);
  });

  test("a 5 px move is a drag: the sim warms, the node follows the cursor in world units, release unpins without selecting", () => {
    const r = rig();
    setTransform(r.camera, { k: 2, x: 5, y: 7 });
    r.input.onPointerDown(r.ev(25, 27));
    r.input.onPointerMove(r.ev(30, 27));
    assert.equal(r.sim.dragging, true);
    assert.equal(r.sim.sim!.alphaTarget(), 0.3);
    assert.equal(r.sim.active, true);
    assert.equal(r.nodes[0]!.fx, 12.5); // (30 − 5) / 2
    assert.equal(r.nodes[0]!.fy, 10);
    r.input.onPointerUp(r.ev(30, 27));
    assert.equal(r.nodes[0]!.fx, null);
    assert.equal(r.sim.sim!.alphaTarget(), 0);
    assert.deepEqual(r.log.select, []);
  });

  test("a node drag wakes the frame loop on press, on every move and on release", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(10, 10));
    const afterDown = r.log.dirty;
    assert.ok(afterDown >= 1, "press wakes the loop");
    r.input.onPointerMove(r.ev(30, 10));
    const afterFirst = r.log.dirty;
    assert.ok(afterFirst > afterDown, "drag start wakes the loop");
    r.input.onPointerMove(r.ev(40, 10));
    assert.ok(r.log.dirty > afterFirst, "each drag move wakes the loop");
    const beforeUp = r.log.dirty;
    r.input.onPointerUp(r.ev(40, 10));
    assert.ok(r.log.dirty > beforeUp, "release wakes the loop");
  });

  test("a right press does nothing", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(10, 10, { button: 2 }));
    assert.equal(r.nodes[0]!.fx ?? null, null);
    r.input.onPointerMove(r.ev(60, 60, { button: 2 }));
    assert.deepEqual(r.camera.transform, { k: 1, x: 0, y: 0 });
  });

  test("any new press cancels a flight and clears autoFit", () => {
    const r = rig();
    r.camera.flight = { k: 2, x: 0, y: 0 };
    r.camera.autoFit = true;
    r.input.onPointerDown(r.ev(300, 300));
    assert.equal(r.camera.flight, null);
    assert.equal(r.camera.autoFit, false);
  });
});

describe("empty stage", () => {
  test("a press of 4 px or less is a stage click", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(300, 300));
    r.input.onPointerMove(r.ev(304, 300));
    r.input.onPointerUp(r.ev(304, 300));
    assert.equal(r.log.stage, 1);
    assert.equal(CLICK_SLOP, 4);
    assert.deepEqual(r.camera.transform, { k: 1, x: 0, y: 0 });
  });

  test("a longer press pans the camera with the pointer and is not a click", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(300, 300));
    r.input.onPointerMove(r.ev(320, 310));
    r.input.onPointerMove(r.ev(330, 310));
    r.input.onPointerUp(r.ev(330, 310));
    assert.deepEqual(r.camera.transform, { k: 1, x: 30, y: 10 });
    assert.equal(r.log.stage, 0);
  });

  test("a touch click on a group bubble zooms to the group; a mouse click does not", () => {
    const touch = rig({ group: { id: "g" } });
    touch.input.onPointerDown(touch.ev(300, 300, { pointerType: "touch" }));
    touch.input.onPointerUp(touch.ev(300, 300, { pointerType: "touch" }));
    assert.deepEqual(touch.log.zoomedTo, ["g"]);
    const mouse = rig({ group: { id: "g" } });
    mouse.input.onPointerDown(mouse.ev(300, 300));
    mouse.input.onPointerUp(mouse.ev(300, 300));
    assert.deepEqual(mouse.log.zoomedTo, []);
  });

  test("two touches pinch about the midpoint", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(200, 200, { pointerType: "touch", pointerId: 1 }));
    r.input.onPointerDown(r.ev(300, 200, { pointerType: "touch", pointerId: 2 }));
    r.input.onPointerMove(r.ev(150, 200, { pointerType: "touch", pointerId: 1 }));
    r.input.onPointerMove(r.ev(350, 200, { pointerType: "touch", pointerId: 2 }));
    assert.equal(r.camera.transform.k, 2);
    assert.deepEqual(worldToScreen(r.camera.transform, { x: 250, y: 200 }), { x: 250, y: 200 }); // the world point first under the midpoint is still under it
  });
});

describe("touch gestures", () => {
  const touch = (id: number) => ({ pointerType: "touch", pointerId: id });

  test("a third finger during a pinch is ignored: it pins nothing, and the pinch carries on until fewer than two remain", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(200, 200, touch(1)));
    r.input.onPointerDown(r.ev(300, 200, touch(2)));
    r.input.onPointerDown(r.ev(10, 10, touch(3))); // on node a
    assert.equal(r.nodes[0]!.fx ?? null, null);
    r.input.onPointerUp(r.ev(10, 10, touch(3)));
    r.input.onPointerMove(r.ev(150, 200, touch(1)));
    r.input.onPointerMove(r.ev(350, 200, touch(2)));
    assert.equal(r.camera.transform.k, 2); // still pinching after the third finger left
    assert.deepEqual(r.log.select, []);
  });

  test("lifting one pinch finger leaves a pan, never a click", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(200, 200, touch(1)));
    r.input.onPointerDown(r.ev(300, 200, touch(2)));
    r.input.onPointerUp(r.ev(200, 200, touch(1)));
    r.input.onPointerMove(r.ev(310, 210, touch(2)));
    assert.deepEqual(r.camera.transform, { k: 1, x: 10, y: 10 });
    r.input.onPointerUp(r.ev(310, 210, touch(2)));
    assert.equal(r.log.stage, 0);
  });
});

describe("cancelled gestures", () => {
  test("a cancelled node drag unpins the node, cools the sim and clears the press", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(10, 10));
    r.input.onPointerMove(r.ev(60, 10));
    r.input.onPointerCancel(r.ev(60, 10));
    assert.equal(r.nodes[0]!.fx, null);
    assert.equal(r.sim.dragging, false);
    assert.equal(r.sim.sim!.alphaTarget(), 0);
    r.input.onPointerMove(r.ev(200, 200)); // no press left: nothing pans
    assert.deepEqual(r.camera.transform, { k: 1, x: 0, y: 0 });
    assert.deepEqual(r.log.select, []);
  });

  test("a cancelled touch is forgotten, so the next finger is not half a pinch", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(200, 200, { pointerType: "touch", pointerId: 1 }));
    r.input.onPointerCancel(r.ev(200, 200, { pointerType: "touch", pointerId: 1 }));
    r.input.onPointerDown(r.ev(10, 10, { pointerType: "touch", pointerId: 2 }));
    assert.equal(r.nodes[0]!.fx, 10); // a normal press on node a, not a pinch
  });
});

describe("pan across the click slop", () => {
  test("the camera follows the pointer from the press point with no jump when the slop is crossed", () => {
    const r = rig();
    r.input.onPointerDown(r.ev(300, 300));
    r.input.onPointerMove(r.ev(303, 300));
    assert.deepEqual(r.camera.transform, { k: 1, x: 0, y: 0 });
    r.input.onPointerMove(r.ev(306, 300));
    assert.deepEqual(r.camera.transform, { k: 1, x: 6, y: 0 });
    r.input.onPointerMove(r.ev(308, 300));
    assert.deepEqual(r.camera.transform, { k: 1, x: 8, y: 0 });
  });
});

describe("double click, wheel, menu", () => {
  test("a double-click on a node reports it; on the stage it does not", () => {
    const r = rig();
    r.input.onDoubleClick(r.ev(10, 10));
    r.input.onDoubleClick(r.ev(300, 300));
    assert.deepEqual(r.log.dbl, ["a"]);
  });

  test("the wheel is taken by the map and zooms about the cursor", () => {
    const r = rig();
    let prevented = 0;
    r.input.onWheel({ clientX: 200, clientY: 100, deltaY: -100, deltaMode: 0, preventDefault: () => prevented++ });
    assert.equal(prevented, 1);
    assert.ok(Math.abs((r.camera.zoomTarget ?? 0) - 1.2214) < 1e-4);
    assert.deepEqual(r.camera.zoomAnchor, { x: 200, y: 100 });
  });

  test("the context menu is suppressed", () => {
    const r = rig();
    let prevented = 0;
    r.input.onContextMenu({ preventDefault: () => prevented++ });
    assert.equal(prevented, 1);
  });
});

describe("hover", () => {
  test("a mouse over a node hovers it with a pointer cursor; leaving clears it", () => {
    const r = rig();
    r.input.onPointerMove(r.ev(10, 10));
    assert.equal(r.hover.id, "a");
    assert.equal(r.log.cursor, "pointer");
    r.input.onPointerLeave(r.ev(10, 10));
    assert.equal(r.hover.id, null);
  });

  test("touch never hovers", () => {
    const r = rig();
    r.input.onPointerMove(r.ev(10, 10, { pointerType: "touch" }));
    assert.equal(r.hover.id, null);
  });

  test("leaving while a drag is captured keeps the hover", () => {
    const r = rig();
    r.input.onPointerMove(r.ev(10, 10));
    r.input.onPointerDown(r.ev(10, 10));
    r.input.onPointerMove(r.ev(40, 10));
    r.input.onPointerLeave(r.ev(40, 10));
    assert.equal(r.hover.id, "a");
  });
});

describe("den drag", () => {
  test("dragging the den icon follows the pointer, drops on release, pans nothing, and double-click releases it", () => {
    const r = rig({ den: { x: 250, y: 200 } });
    const t0 = { ...r.camera.transform };
    r.input.onPointerDown(r.ev(250, 200));
    r.input.onPointerMove(r.ev(250 + CLICK_SLOP + 20, 200));
    r.input.onPointerUp(r.ev(250 + CLICK_SLOP + 20, 200));
    assert.equal(r.log.den.length, 2);
    assert.match(r.log.den[0]!, /^drag /);
    assert.equal(r.log.den[1], "drop");
    assert.deepEqual(r.camera.transform, t0);
    r.input.onDoubleClick(r.ev(250, 200));
    assert.equal(r.log.den[2], "unpin");
    assert.deepEqual(r.log.dbl, []);
  });
});

describe("den cursor", () => {
  test("hovering the den shows grab, hovering a wolf does not, and leaving the den resets it", () => {
    const wolf = rig({ overlay: { item: { kind: "wolf", key: "w1" } }, den: { x: 250, y: 200 } });
    wolf.input.onPointerMove(wolf.ev(250, 200));
    assert.equal(wolf.log.cursor, "pointer");
    const r = rig({ den: { x: 250, y: 200 } });
    r.input.onPointerMove(r.ev(250, 200));
    assert.equal(r.log.cursor, "grab");
    r.input.onPointerMove(r.ev(400, 380));
    assert.equal(r.log.cursor, "default");
  });
});

describe("overlay hand-off", () => {
  const hit: Hit = { item: { kind: "wolf", key: "w1" } };

  test("a click on an overlay thing selects it and is not a stage click", () => {
    const r = rig({ overlay: hit });
    r.input.onPointerDown(r.ev(300, 300));
    r.input.onPointerUp(r.ev(300, 300));
    assert.deepEqual(r.log.overlaySel, ["w1"]);
    assert.equal(r.log.stage, 0);
  });

  test("hovering one reports it and drops the node hover", () => {
    const r = rig({ overlay: hit });
    r.input.onPointerMove(r.ev(10, 10));
    assert.deepEqual(r.log.overlayHover, ["w1"]);
    assert.equal(r.hover.id, null);
    assert.equal(r.log.cursor, "pointer");
  });

  test("a hub standing for a graph node hands the press to the node", () => {
    const r = rig({ overlay: { item: { kind: "feature", key: "f", nodeId: "a" } } });
    r.input.onPointerDown(r.ev(10, 10));
    r.input.onPointerUp(r.ev(10, 10));
    assert.deepEqual(r.log.overlaySel, []);
    assert.equal(r.log.select[0]![0], "a");
  });
});
