import { describe, expect, it } from "vitest";
import { V1_ROUTES } from "@wolfpack/protocol";
import { HUB_ROUTE_NAMES } from "./route-names.js";

// Not dispatched through the name table: /healthz is answered before dispatch; GET /v1/kb/domains/:d is a minimal placeholder no handler serves.
const NOT_DISPATCHED = new Set(["GET /healthz", "GET /v1/kb/domains/:d"]);

describe("route-names", () => {
  it("names every V1_ROUTES entry the hub dispatches (a missing row answers 404 silently)", () => {
    const missing = V1_ROUTES.map((r) => `${r.method} ${r.path}`).filter((k) => !(k in HUB_ROUTE_NAMES) && !NOT_DISPATCHED.has(k));
    expect(missing).toEqual([]);
  });

  it("has no row for a route V1_ROUTES no longer defines", () => {
    const keys = new Set(V1_ROUTES.map((r) => `${r.method} ${r.path}`));
    expect(Object.keys(HUB_ROUTE_NAMES).filter((k) => !keys.has(k))).toEqual([]);
  });
});
