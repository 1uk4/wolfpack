import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { wolfOrbitPos } from "./wolf-orbit.ts";

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe("topic dot orbit", () => {
  it("sits outside the wolf's buffer arc and moves with the wolf, wherever Home is", () => {
    const at = (x: number, y: number) => wolfOrbitPos({ x, y, r: 10 }, 0, 0, true, 1);
    const a = at(0, 0);
    const b = at(5000, -3000);
    assert.equal(dist(a, { x: 0, y: 0 }), 24); // r 10 + arc gap 5 + dot gap 9
    assert.equal(dist(b, { x: 5000, y: -3000 }), 24);
    assert.equal(b.x - a.x, 5000);
    assert.equal(b.y - a.y, -3000);
  });
  it("circles over time unless motion is reduced", () => {
    const w = { x: 0, y: 0, r: 10 };
    assert.notDeepEqual(wolfOrbitPos(w, 0, 0, false, 1), wolfOrbitPos(w, 0, 3000, false, 1));
    assert.deepEqual(wolfOrbitPos(w, 0, 0, true, 1), wolfOrbitPos(w, 0, 3000, true, 1));
  });
});
