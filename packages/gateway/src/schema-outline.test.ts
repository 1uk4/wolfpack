import { describe, expect, it } from "vitest";
import { describeSchema } from "./schema-outline.js";

const text = (definition: unknown, path?: string, maxBytes = 6000) => describeSchema(definition, { path, maxBytes });
const big = {
  description: "héllo wörld ✓ ".repeat(2000),
  inputSchema: {
    type: "object",
    properties: {
      "a.b/c~d#e": { type: "object", description: "ünï", properties: { x: { type: "string", description: "ß".repeat(9000) } } },
      tree: { $ref: "#/$defs/Node" },
    },
    required: ["tree"],
    $defs: { Node: { type: "object", properties: { child: { $ref: "#/$defs/Node" }, note: { type: "string", description: "é".repeat(5000) } } } },
  },
};

describe("describeSchema", () => {
  it("keeps multi-byte text under the byte limit", () => {
    for (const path of [undefined, "description", "/$defs/Node"]) {
      const out = text(big, path);
      expect(out.ok).toBe(true);
      expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(6000);
    }
  });

  it("names a path for a part it cuts, and that path can be fetched", () => {
    const outline = text(big);
    expect(outline.text).toContain('"tree"');
    expect(outline.text).toContain("required");
    expect(outline.text).toContain('path "/properties/a.b~1c~0d~u23;e"');
    const part = text(big, "/properties/a.b~1c~0d~u23;e");
    expect(part.ok).toBe(true);
    expect(part.text).toContain("ünï");
  });

  it("shows a recursive $ref once without expanding it", () => {
    const out = text(big, "/$defs/Node/properties/child");
    expect(out.text).toContain('"$ref": "#/$defs/Node"');
    expect(out).toMatchObject({ delivered: { full: ["/$defs/Node/properties/child"] } });
  });

  it("lists the valid paths for an unknown one", () => {
    const out = text(big, "/properties/nope");
    expect(out.ok).toBe(false);
    expect(out.text).toContain('"/properties/tree"');
  });

  it("does not throw on hostile shapes and writes no control characters", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 5000; i++) deep = { items: deep };
    const shapes = [
      true,
      [],
      null,
      7,
      "x",
      { properties: null },
      { properties: [1], required: 3, anyOf: {} },
      deep,
      JSON.parse('{"properties":{"__proto__":{"type":5},"a\\u0007\\u202e":{"description":"\\u001b[31m\\u009b"}},"$ref":"#/__proto__"}'),
    ];
    for (const inputSchema of shapes) {
      const out = text({ inputSchema, description: "\u001b\u0000d" });
      expect(out.ok).toBe(true);
      expect(out.text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202e]/);
    }
    expect(text({ inputSchema: shapes.at(-1) }).text).toContain("__proto__");
  });

  it("looks at only a bounded part of an enormous schema", () => {
    const properties = Object.fromEntries(Array.from({ length: 170_000 }, (_, i) => [`p${i}`, 1]));
    expect(text({ inputSchema: { properties } }, "/properties/p160000").ok).toBe(false);
  });

  it("outlines millions of format characters without writing them all out", () => {
    const description = "\u007f".repeat(3_900_000);
    const start = performance.now();
    expect(text({ inputSchema: { properties: { a: { description } } } }).ok).toBe(true);
    expect(performance.now() - start).toBeLessThan(4000);
  }, 30_000);
});
