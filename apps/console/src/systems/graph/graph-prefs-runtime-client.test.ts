import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBrowserClient } from "@wolfpack/client/browser";
import { graphPrefsFor } from "./service.ts";

/** The positions go to /v1/graph/positions through the client the runtime really builds (createBrowserClient), not a hand-made stub. */
describe("graph prefs on the real browser client", () => {
  it("loads and commits positions on /v1/graph/positions, not the pref", async () => {
    const calls: string[] = [];
    const fetchStub: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://hub");
      calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
      if (url.pathname === "/v1/graph/positions") return Response.json(init?.method === "PUT" ? { stored: 1 } : { positions: { "ent:a": { x: 1, y: 2 } } });
      return Response.json({ value: null });
    };
    const client = createBrowserClient({ fetch: fetchStub, baseUrl: "http://hub" } as never);
    const g = graphPrefsFor(client);
    assert.deepEqual((await g.loadPositions()).positions, { "ent:a": { x: 1, y: 2 } });
    assert.equal(await g.commitPositions({ "ent:b": { x: 3, y: 4 } }), true);
    assert.ok(calls.includes("GET /v1/graph/positions"), calls.join());
    assert.ok(calls.includes("PUT /v1/graph/positions"), calls.join());
  });
});
