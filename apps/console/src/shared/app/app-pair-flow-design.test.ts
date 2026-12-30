import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NEXT_PUBLIC_DESIGN_CATALOGUE = "1";
const { routeGate } = await import("./pair-flow.ts");

test("lets an unpaired browser open the design page, and nothing else, when the catalogue is built in", () => {
  assert.equal(routeGate({ paired: false, path: "/design" }), null);
  assert.equal(routeGate({ paired: false, path: "/work" }), "/pair");
});
