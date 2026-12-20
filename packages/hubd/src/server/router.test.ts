import { describe, expect, it } from "vitest";
import { createRouter, type RouteArgs } from "./router.js";

const args = {} as RouteArgs;
const ctx = { dataDir: "/d" };

describe("router", () => {
  it("refuses a route name registered twice, across calls too", () => {
    const r = createRouter();
    r.register({ a: () => {} });
    expect(() => r.register({ a: () => {} })).toThrow("route a is registered twice");
  });

  it("runs the handler registered under the name and the fallback for any other name", async () => {
    const r = createRouter();
    const seen: string[] = [];
    r.register({ a: (c) => void seen.push(`a:${c.dataDir}`) });
    r.fallback(() => void seen.push("fallback"));
    await r.handle("a", ctx, args);
    await r.handle("b", ctx, args);
    expect(seen).toEqual(["a:/d", "fallback"]);
  });

  it("answers not_found when a name has no handler and no fallback is set", async () => {
    await expect(createRouter().handle("x", ctx, args)).rejects.toMatchObject({ code: "not_found", message: "no handler for x" });
  });
});
