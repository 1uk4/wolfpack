/** Guard for the stub's V1 name table: no stale rows, every row reaches its handler, and a V1 route it does not serve is a 404. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { V1_ROUTE_KEYS } from "../../v1/routes.js";
import { StubServer } from "./server.js";
import { STUB_ROUTE_NAMES } from "./route-names.js";

const stub = new StubServer({ delayMs: 1 });
let url = "";
beforeAll(async () => {
  url = await stub.listen();
});
afterAll(() => stub.close());

describe("stub route-names", () => {
  it("has a row only for a route V1_ROUTES defines, each naming its own handler", () => {
    const keys = new Set<string>(V1_ROUTE_KEYS);
    expect(Object.keys(STUB_ROUTE_NAMES).filter((k) => !keys.has(k))).toEqual([]);
    const names = Object.values(STUB_ROUTE_NAMES);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it("dispatches every row to its handler, never `no route` or a wrong-method 400", async () => {
    const unrouted: string[] = [];
    for (const key of Object.keys(STUB_ROUTE_NAMES)) {
      const [method, path] = key.split(" ") as [string, string];
      // An unknown wolf and thread: every handler refuses it before doing anything (and never opens a stream).
      const concrete = path.replace(/:(\w+)/g, (_, k: string) => (k === "name" ? "nobody" : k === "id" ? "nobody%2Fx" : `p-${k}`));
      const res = await fetch(url + concrete, {
        method,
        signal: AbortSignal.timeout(2000),
        ...(method === "GET" || method === "DELETE" ? {} : { headers: { "Content-Type": "application/json" }, body: "{}" }),
      });
      const text = await res.text();
      if (/no route|not allowed/.test(text)) unrouted.push(`${key}: ${res.status} ${text}`);
    }
    expect(unrouted).toEqual([]);
  });

  it("answers 404 not_found for a V1 route it does not serve, instead of leaving the request open", async () => {
    const res = await fetch(`${url}/v1/wolves/howler/prompts`, { signal: AbortSignal.timeout(2000) });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
});
