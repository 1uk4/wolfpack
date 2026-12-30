import { describe, expect, it } from "vitest";
import { definitionHash } from "./definition-hash.js";

describe("definitionHash", () => {
  const base = { name: "read", inputSchema: { type: "object", properties: { a: {}, b: {} } }, "x-unknown": [1, 2] };

  it("ignores object key order", () => {
    const reordered = { "x-unknown": [1, 2], inputSchema: { properties: { b: {}, a: {} }, type: "object" }, name: "read" };
    expect(definitionHash(reordered)).toBe(definitionHash(base));
  });
  it("refuses numbers that would hash like another value", () => {
    for (const text of ['{"a":1e400}', '{"a":9007199254740993}'])
      expect(() => definitionHash(JSON.parse(text))).toThrow(expect.objectContaining({ kind: "server_error" }));
  });
  it("refuses deep nesting with a typed failure", () => {
    const deep = JSON.parse("[".repeat(100_000) + "]".repeat(100_000)) as unknown;
    expect(() => definitionHash(deep)).toThrow(expect.objectContaining({ kind: "too_large" }));
  });
  it("changes with an unknown field, an annotation or array order", () => {
    expect(definitionHash({ ...base, "x-unknown": [2, 1] })).not.toBe(definitionHash(base));
    expect(definitionHash({ ...base, annotations: { readOnlyHint: true } })).not.toBe(definitionHash(base));
  });
});
