import { describe, expect, it } from "vitest";
import { definitionHash } from "./definition-hash.js";

describe("definitionHash", () => {
  const base = { name: "read", inputSchema: { type: "object", properties: { a: {}, b: {} } }, "x-unknown": [1, 2] };

  it("ignores object key order", () => {
    const reordered = { "x-unknown": [1, 2], inputSchema: { properties: { b: {}, a: {} }, type: "object" }, name: "read" };
    expect(definitionHash(reordered)).toBe(definitionHash(base));
  });
  it("changes with an unknown field, an annotation or array order", () => {
    expect(definitionHash({ ...base, "x-unknown": [2, 1] })).not.toBe(definitionHash(base));
    expect(definitionHash({ ...base, annotations: { readOnlyHint: true } })).not.toBe(definitionHash(base));
  });
});
