import { describe, expect, it } from "vitest";
import { ROUTES, buildPath, matchRoute } from "./index.js";

describe("route table", () => {
  it("matches every route and decodes params", () => {
    expect(matchRoute("GET", "/v1/wolves")).toMatchObject({ name: "listWolves" });
    expect(matchRoute("POST", "/v1/threads")).toMatchObject({ name: "createThread" });
    expect(matchRoute("GET", "/v1/wolves/howler/threads")).toBeUndefined();
    expect(matchRoute("GET", "/v1/threads/howler%2Fhome/stream")).toMatchObject({ name: "streamThread", params: { id: "howler/home" } });
  });
  it("distinguishes unknown path from wrong method", () => {
    expect(matchRoute("GET", "/v1/nope")).toBeUndefined();
    expect(matchRoute("DELETE", "/v1/wolves")).toBe("method");
  });
  it("buildPath round-trips through matchRoute", () => {
    for (const [name, r] of Object.entries(ROUTES)) {
      const p = buildPath(name as keyof typeof ROUTES, { name: "a/b", id: "a/b", attachmentId: "x", diagramId: "viz-a-1.png", callId: "call_1", page: "0", qid: "q1", domain: "alpha", workId: "work-x-1", rid: "req-1", key: "k", setId: "s1", jobId: "j1" });
      expect(matchRoute(r.method, p)).toMatchObject({ name });
    }
  });
});
