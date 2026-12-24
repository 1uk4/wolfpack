import { describe, expect, it } from "vitest";
import { V1ClientError, createV1Client } from "../index.js";
import { onePage } from "./request.js";

const stub = (status: number, body: unknown) =>
  (async () => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body }) as unknown as Response) as unknown as typeof fetch;
const client = (status: number, body: unknown) => createV1Client({ baseUrl: "http://hub", token: "t", fetch: stub(status, body) });

describe("listLoops", () => {
  it("answers an empty loops list as no items, not a bad response", async () => {
    const res = await client(200, { timezone: "UTC", items: [] }).work.listLoops({});
    expect(res.items).toEqual([]);
    expect(res.timezone).toBe("UTC");
  });
  it("still rejects when the hub answers 500", async () => {
    await expect(client(500, { error: { code: "internal", message: "boom", requestId: "r" } }).work.listLoops({})).rejects.toBeInstanceOf(V1ClientError);
  });
});

describe("onePage", () => {
  // A strict object schema stand-in (the client has no zod dependency): rejects any key outside its shape.
  const strict = (keys: string[]) => ({
    shape: Object.fromEntries(keys.map((k) => [k, true])),
    safeParse: (v: unknown) => ({ success: Object.keys(v as object).every((k) => keys.includes(k)) }),
  });
  it("leaves a list alone when the route schema declares no next, so a strict {items} schema validates", () => {
    const schema = strict(["items"]);
    expect(schema.safeParse(onePage({ items: [] }, schema)).success).toBe(true);
    expect(schema.safeParse(onePage([], schema)).success).toBe(true);
  });
  it("adds next: null when the schema declares it", () => {
    expect(onePage({ items: [] }, strict(["items", "next"]))).toEqual({ items: [], next: null });
  });
});
