import { describe, expect, it } from "vitest";
import { decide, isStale } from "./self-rebuild.js";

const a = { tree: "aaa", dirty: false };

describe("self-rebuild decision", () => {
  it("is stale when the tree hash differs, the dirty flag flips, or there is no stamp", () => {
    expect(isStale(a, { tree: "bbb", dirty: false })).toBe(true);
    expect(isStale(a, { tree: "aaa", dirty: true })).toBe(true);
    expect(isStale(undefined, a)).toBe(true);
    expect(isStale(a, { ...a })).toBe(false);
  });

  it("rebuilds only a stale git checkout and honours the escape hatch", () => {
    const stale = { tree: "bbb", dirty: false };
    expect(decide({ env: {}, current: stale, stamp: a })).toBe("rebuild");
    expect(decide({ env: {}, current: a, stamp: a })).toBe("fresh");
    expect(decide({ env: {}, current: undefined, stamp: a })).toBe("skip"); // installed copy / not a checkout
    expect(decide({ env: { WOLFPACK_NO_SELF_REBUILD: "1" }, current: stale, stamp: a })).toBe("skip");
  });
});
