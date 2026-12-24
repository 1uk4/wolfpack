import { describe, expect, it } from "vitest";
import { V1ClientError, createV1Client } from "../index.js";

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
