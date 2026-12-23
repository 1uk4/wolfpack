import { describe, expect, it } from "vitest";
import { V1_ROUTES } from "./routes.js";
import { createV1RouteMatcher } from "./match.js";

// A table naming every V1 route by its own key, so a match says which row won.
const ALL = Object.fromEntries(V1_ROUTES.map((r) => [`${r.method} ${r.path}`, `${r.method} ${r.path}`]));
const match = createV1RouteMatcher(ALL);
const sample = (path: string) => path.replace(/:(\w+)/g, (_, k: string) => `p-${k}`);

describe("createV1RouteMatcher", () => {
  it("matches every V1_ROUTES key to itself with its params decoded, a literal segment beating a :param", () => {
    const wrong = V1_ROUTES.flatMap((r) => {
      const m = match(r.method, sample(r.path));
      return typeof m === "object" && m.name === `${r.method} ${r.path}` ? [] : [`${r.method} ${r.path} -> ${typeof m === "object" ? m.name : m}`];
    });
    expect(wrong).toEqual([]);
    expect(match("GET", "/v1/machines/keys")).toMatchObject({ name: "GET /v1/machines/keys", params: {} });
    expect(match("GET", "/v1/threads/alpha%2Fhome/cards/c1")).toMatchObject({
      name: "GET /v1/threads/:id/cards/:callId",
      params: { id: "alpha/home", callId: "c1" },
    });
  });

  it("says `method` for a known path with another method, undefined for an unknown path or a row outside its table", () => {
    expect(match("DELETE", "/v1/threads")).toBe("method");
    expect(match("GET", "/v1/nowhere")).toBeUndefined();
    const only = createV1RouteMatcher({ "GET /v1/threads": { name: "listThreads", extra: 1 } });
    expect(only("GET", "/v1/threads")).toMatchObject({ name: "listThreads", entry: { name: "listThreads", extra: 1 } });
    expect(only("GET", "/v1/machines")).toBeUndefined();
  });
});
