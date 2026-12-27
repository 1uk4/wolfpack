import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getKbHover, setKbHover, subscribeKbHover } from "./kb-hover.ts";

describe("kb hover store", () => {
  it("holds the hovered focus, tells subscribers on each change, and stops after unsubscribe", () => {
    let calls = 0;
    const off = subscribeKbHover(() => {
      calls++;
    });
    assert.equal(getKbHover(), null);
    setKbHover({ wolf: "alpha", sectionPath: ["s1"] });
    assert.deepEqual(getKbHover(), { wolf: "alpha", sectionPath: ["s1"] });
    setKbHover(null);
    assert.equal(getKbHover(), null);
    assert.equal(calls, 2);
    off();
    setKbHover({ wolf: "b" });
    assert.equal(calls, 2);
    setKbHover(null);
  });
});
