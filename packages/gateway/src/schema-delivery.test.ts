import { describe, expect, it } from "vitest";
import { checkDelivered, createDeliveryRecord } from "./schema-delivery.js";
import { describeSchema } from "./schema-outline.js";

const definition = {
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string" },
      filter: {
        anyOf: [
          { type: "object", properties: { kind: { const: "event" }, note: { type: "string", description: "e".repeat(6000) } } },
          { type: "object", properties: { kind: { const: "person" }, note: { type: "string", description: "p".repeat(6000) } } },
        ],
      },
    },
  },
};

const setup = () => {
  const record = createDeliveryRecord();
  const fetch = (path?: string, of: unknown = definition) => {
    const out = describeSchema(of, { path, maxBytes: 6000 });
    if (!out.ok) throw new Error(out.text);
    record.add("c", "t", of, out.delivered);
  };
  const check = (args: unknown, of: unknown = definition) => checkDelivered(record.delivered("c", "t", of), of, args);
  const fetchUntilAllowed = (args: unknown) => {
    let result = check(args);
    for (let i = 0; !result.ok && i < 20; i++) {
      for (const path of result.paths) fetch(path);
      result = check(args);
    }
    return result;
  };
  return { fetch, check, fetchUntilAllowed };
};

describe("checkDelivered", () => {
  it("refuses until the outline was delivered", () => {
    const { fetch, check } = setup();
    expect(check({ name: "x" })).toMatchObject({ ok: false, paths: [""] });
    fetch();
    expect(check({ name: "x" })).toMatchObject({ ok: true });
  });

  it("refuses a call using an undelivered part and passes it once fetched, asking only for branches that can match", () => {
    const { fetch, check, fetchUntilAllowed } = setup();
    fetch();
    const args = { filter: { kind: "event", note: "n" } };
    const first = check(args);
    expect(first.ok).toBe(false);
    for (const path of first.paths) expect(first.message).toContain(`"${path}"`);
    expect(fetchUntilAllowed(args)).toMatchObject({ ok: true });
    expect(check({ filter: { kind: "person", note: "n" } }).ok).toBe(false);
  });

  it("needs delivery again after the definition changes", () => {
    const { fetch, check } = setup();
    fetch();
    const changed = { ...definition, description: "new" };
    expect(check({ name: "x" }, changed)).toMatchObject({ ok: false, paths: [""] });
  });

  it("says an argument is not declared when the schema allows no others", () => {
    const { fetch, check } = setup();
    fetch();
    expect(check({ extra: 1 })).toMatchObject({ ok: false, paths: [], message: expect.stringContaining('"extra"') });
  });

  it("does not throw on hostile shapes", () => {
    const { check } = setup();
    for (const inputSchema of [true, null, [1], { $ref: "#" }, { anyOf: [null, { $ref: "#" }] }, { properties: 4, items: "x" }])
      for (const args of [null, [], JSON.parse('{"__proto__":1}'), "s"]) expect(() => check(args, { inputSchema })).not.toThrow();
  });
});

describe("checkDelivered on a schema built to be slow", () => {
  const all = { full: new Set([""]), outlined: new Set<string>(), pages: new Map() };
  const many = (n: number, $ref: string) => Array.from({ length: n }, () => ({ $ref }));
  const timed = (inputSchema: unknown, args: unknown, within = 3000) => {
    const start = performance.now();
    const result = checkDelivered(all, { inputSchema }, args);
    expect(performance.now() - start).toBeLessThan(within);
    return result;
  };
  const tooLarge = { ok: false, message: expect.stringContaining("too large") };

  it.each([100, 200, 3000])("refuses quickly when %i branches fan out through $refs", (n) => {
    const $defs = { a: { anyOf: many(n, "#/$defs/b") }, b: { anyOf: many(n, "#/$defs/c") }, c: { anyOf: many(n, "#/$defs/d") }, d: { type: "string" } };
    expect(timed({ $defs, properties: { x: { $ref: "#/$defs/a" } } }, { x: 1 })).toMatchObject(tooLarge);
  });

  it("refuses quickly when each branch is costly to compare", () => {
    const long = Array.from({ length: 50_000 }, (_, i) => `v${i}`);
    const $defs = { a: { type: long, enum: long } };
    expect(timed({ $defs, properties: { x: { oneOf: many(5000, "#/$defs/a") } } }, { x: "no" })).toMatchObject(tooLarge);
  });

  it("does not grow the undeclared list with every level of repeated $refs", () => {
    const $defs: Record<string, unknown> = { d40: { type: "object", additionalProperties: false } };
    for (let i = 0; i < 40; i++) $defs[`d${i}`] = { allOf: many(2, `#/$defs/d${i + 1}`) };
    expect(timed({ $defs, $ref: "#/$defs/d0" }, { extra: 1 })).toMatchObject({ ok: false, message: expect.stringContaining('"extra"') });
  });

  it("refuses a very long chain of $refs without running out of stack", () => {
    const $defs: Record<string, unknown> = {};
    for (let i = 0; i < 15_000; i++) $defs[`d${i}`] = { $ref: `#/$defs/d${i + 1}` };
    expect(timed({ $defs, $ref: "#/$defs/d0" }, {})).toMatchObject(tooLarge);
  });

  it("does not follow a $ref longer than a path can be", () => {
    const $ref = `#/${"/".repeat(3_900_000)}`;
    for (const inputSchema of [{ $ref }, { anyOf: [{ $ref }] }]) expect(timed(inputSchema, {})).toEqual({ ok: true });
  });

  it("refuses before comparing very many argument names with very many branches", () => {
    const x = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`k${i}`, 1]));
    expect(timed({ properties: { x: { anyOf: Array.from({ length: 10_000 }, () => ({ properties: {} })) } } }, { x }, 1500)).toMatchObject(tooLarge);
  });

  it("refuses before decoding very many long $refs", () => {
    const anyOf = many(7000, `#/${"a/".repeat(249)}`);
    expect(timed({ properties: { x: { anyOf } } }, { x: 1 }, 1500)).toMatchObject(tooLarge);
  });

  it("counts a huge keyword name before writing its path", () => {
    expect(timed({ ["~".repeat(1_900_000)]: 1 }, {})).toMatchObject(tooLarge);
  });
});
