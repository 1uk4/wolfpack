/** Seam: src/shared/ui/dismiss.ts: layered Esc stack and scrim dismissal. Misses real pointer physics. */
import "../../testing/dom";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { backdropDismiss, pushEscLayer } from "./dismiss.ts";

const esc = () => document.dispatchEvent(Object.assign(new (globalThis as any).Event("keydown", { bubbles: true }), { key: "Escape" }));

describe("Esc layers", () => {
  it("Esc calls only the topmost handler; after it pops, the one below gets the next Esc", () => {
    const hits: string[] = [];
    const popA = pushEscLayer(() => hits.push("a"));
    const popB = pushEscLayer(() => hits.push("b"));
    esc();
    popB();
    esc();
    popA();
    esc();
    assert.deepEqual(hits, ["b", "a"]);
  });
});

describe("backdropDismiss", () => {
  const scrim = {};
  const inner = {};
  const ev = (target: object) => ({ target, currentTarget: scrim });
  it("closes only when pointerdown, pointerup and click all land on the scrim", () => {
    let n = 0;
    const p = backdropDismiss(() => n++);
    p.onPointerDown(ev(scrim) as never);
    p.onPointerUp(ev(scrim) as never);
    p.onClick(ev(scrim) as never);
    assert.equal(n, 1);
  });
  it("a drag that starts inside the sheet and ends on the scrim does not close", () => {
    let n = 0;
    const p = backdropDismiss(() => n++);
    p.onPointerDown(ev(inner) as never);
    p.onPointerUp(ev(scrim) as never);
    p.onClick(ev(scrim) as never);
    assert.equal(n, 0);
  });
});
