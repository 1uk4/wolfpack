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
