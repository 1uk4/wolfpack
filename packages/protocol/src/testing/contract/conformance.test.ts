import { describe, expect, it } from "vitest";
import { findV1Route, type V1Route } from "../../v1/index.js";
import { runConformance } from "./conformance.js";

const pack = findV1Route("GET", "/v1/pack") as V1Route;
const threads = findV1Route("POST", "/v1/threads") as V1Route;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const envelope = (code: string, status: number) => json(status, { error: { code, message: "x", requestId: "r1" } });

/** A fake hub: `handler` answers `METHOD /path`; anything else is a plain 404 (as an unknown route is). */
function fake(handler: Record<string, () => Response>): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    return (handler[`${init?.method ?? "GET"} ${path}`] ?? (() => json(404, { error: "not found" })))();
  }) as unknown as typeof fetch;
}
const run = (handler: Record<string, () => Response>, mode: "strict" | "transition", routes: V1Route[]) =>
  runConformance({ baseUrl: "http://hub", fetch: fake(handler), mode, routes, undeclaredProbes: [] });

describe("conformance harness", () => {
  it("fails an unserved route in strict mode and reports it pending in transition mode", async () => {
    expect((await run({}, "strict", [pack]))[0]).toMatchObject({ status: "fail" });
    expect((await run({}, "transition", [pack]))[0]).toMatchObject({ status: "pending" });
  });

  it("fails a response with an unknown field and passes an exact one", async () => {
    const bad = await run({ "GET /v1/pack": () => json(200, { revision: 1, etag: "e.1", pack: {}, extra: 1 }) }, "strict", [pack]);
    expect(bad[0]).toMatchObject({ status: "fail" });
    const good = await run({ "GET /v1/pack": () => json(200, { revision: 1, etag: "e.1", pack: {} }) }, "strict", [pack]);
    expect(good[0]).toEqual({ route: "GET /v1/pack", status: "ok" });
  });

  it("fails an error whose status does not match its code or is not declared for the route", async () => {
    const wrongStatus = await run({ "GET /v1/pack": () => envelope("forbidden", 401) }, "strict", [pack]);
    expect(wrongStatus[0]?.reason).toContain("must be status 403");
    const undeclared = await run({ "GET /v1/pack": () => envelope("machine_offline", 503) }, "strict", [pack]);
    expect(undeclared[0]?.reason).toContain("not declared");
    const fine = await run({ "GET /v1/pack": () => envelope("unauthenticated", 401) }, "strict", [pack]);
    expect(fine[0]?.status).toBe("ok");
  });

  it("requires a write route to reject an unknown request field with 400", async () => {
    const accepted = await run({ "POST /v1/threads": () => json(201, {}) }, "strict", [threads]);
    expect(accepted[0]?.reason).toContain("unknown request field accepted");
    const rejected = await run({ "POST /v1/threads": () => envelope("invalid_request", 400) }, "strict", [threads]);
    expect(rejected[0]?.status).toBe("ok");
  });

  it("in transition mode fails a v1-shaped but wrong response and keeps a legacy-shaped one pending", async () => {
    const wrongStatus = await run({ "GET /v1/pack": () => envelope("forbidden", 401) }, "transition", [pack]);
    expect(wrongStatus[0]).toMatchObject({ status: "fail" });
    const extra = await run({ "GET /v1/pack": () => json(200, { revision: 1, etag: "e.1", pack: {}, extra: 1 }) }, "transition", [pack]);
    expect(extra[0]).toMatchObject({ status: "fail" });
    const accepted = await run({ "POST /v1/threads": () => json(201, {}) }, "transition", [threads]);
    expect(accepted[0]?.status).toBe("pending");
    const legacy = await run({ "GET /v1/pack": () => json(200, { devices: [] }) }, "transition", [pack]);
    expect(legacy[0]).toMatchObject({ status: "pending" });
    const legacyErr = await run({ "GET /v1/pack": () => json(500, { error: "boom" }) }, "transition", [pack]);
    expect(legacyErr[0]).toMatchObject({ status: "pending" });
  });

  it("cannot tell a missing route from a missing item without a fixture id", async () => {
    const thread = findV1Route("GET", "/v1/threads/:id") as V1Route;
    const served = { "GET /v1/threads/conformance-missing": () => envelope("not_found", 404) };
    expect((await run(served, "transition", [thread]))[0]).toMatchObject({ status: "pending", reason: expect.stringContaining("fixture") });
    expect((await run(served, "strict", [thread]))[0]).toMatchObject({ status: "fail", reason: expect.stringContaining("fixture") });
    const withFixture = await runConformance({
      baseUrl: "http://hub",
      fetch: fake({ "GET /v1/threads/t1": () => json(200, {}) }),
      mode: "strict",
      routes: [thread],
      undeclaredProbes: [],
      fixtures: { "GET /v1/threads/:id": "t1" },
    });
    expect(withFixture[0]?.reason ?? "").not.toContain("fixture");
    const missingFixture = await runConformance({
      baseUrl: "http://hub",
      fetch: fake({ "GET /v1/threads/t1": () => envelope("not_found", 404) }),
      mode: "strict",
      routes: [thread],
      undeclaredProbes: [],
      fixtures: { "GET /v1/threads/:id": "t1" },
    });
    expect(missingFixture[0]).toMatchObject({ status: "fail", reason: expect.stringContaining("fixture") });
  });

  it("fails when an undeclared route is served", async () => {
    const v = await runConformance({
      baseUrl: "http://hub",
      fetch: fake({ "GET /v1/secret": () => json(200, {}) }),
      routes: [],
      undeclaredProbes: ["GET /v1/secret", "GET /v1/nothing"],
    });
    expect(v.map((x) => x.status)).toEqual(["fail", "ok"]);
  });
});
