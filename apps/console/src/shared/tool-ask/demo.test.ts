import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(process.env, { NODE_ENV: "production", NEXT_PUBLIC_DESIGN_CATALOGUE: "1" });
const { isDemoAsk } = await import("./demo");

test("keeps sample calls away from the hub in a production build with the design page on", () => {
  assert.equal(isDemoAsk("ask-demo-short"), true);
  assert.equal(isDemoAsk("ask-1"), false);
});
