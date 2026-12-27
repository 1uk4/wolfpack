/** Graph positions routes: GET/PUT /v1/graph/positions (work-wolfpack-xvPaHx5). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTokenStore } from "../auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { createGraphPositionsStore } from "./graph-positions.js";
import { seedTokens } from "../../testing/tokens.js";

let dir = "";
let hub: HubServer;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-gpos-"));
  seedTokens(dir, ["hA"]);
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30 });
});
afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});
function device() {
  const s = createTokenStore(dir);
  return s.redeem(s.mintPairingCode({ kind: "console" }).code, "dev", "console").token;
}
const call = (token: string | undefined, method: string, body?: unknown) =>
  fetch(hub.url + "/v1/graph/positions", {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("graph positions routes", () => {
  it("answers an empty map first, then merges PUT batches by node id", async () => {
    const t = device();
    expect(await (await call(t, "GET")).json()).toEqual({ positions: {} });
    expect(await (await call(t, "PUT", { positions: { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } } })).json()).toEqual({ stored: 2 });
    expect(await (await call(t, "PUT", { positions: { b: { x: 9, y: 9 }, c: { x: 5, y: 6 } } })).json()).toEqual({ stored: 3 });
    expect((await (await call(t, "GET")).json()).positions).toEqual({ a: { x: 1, y: 2 }, b: { x: 9, y: 9 }, c: { x: 5, y: 6 } });
  });

  it("keeps every position of a large batch (no 32 KB cap)", async () => {
    const t = device();
    const positions: Record<string, { x: number; y: number }> = {};
    for (let i = 0; i < 5000; i++) positions[`kb-wolfpack-node${i}`] = { x: i, y: -i };
    expect((await call(t, "PUT", { positions })).status).toBe(200);
    expect(Object.keys((await (await call(t, "GET")).json()).positions)).toHaveLength(5000);
  });

  it("rejects a malformed body", async () => {
    const t = device();
    expect((await call(t, "PUT", { positions: { a: { x: "no" } } })).status).toBe(400);
    expect((await call(t, "PUT", { positions: { ["k".repeat(513)]: { x: 1, y: 2 } } })).status).toBe(400);
  });

  it("rejects a coordinate beyond +-1e5", async () => {
    const t = device();
    expect((await call(t, "PUT", { positions: { a: { x: 100_001, y: 0 } } })).status).toBe(400);
    expect((await call(t, "PUT", { positions: { a: { x: 0, y: -1e5 } } })).status).toBe(200);
  });

  it("answers positions_unreadable for a corrupt file and never lets a PUT overwrite it", async () => {
    writeFileSync(join(dir, "graph-positions.json"), "{not json");
    const t = device();
    const g = await call(t, "GET");
    expect(g.status).toBe(500);
    expect(JSON.stringify(await g.json())).toContain("positions_unreadable");
    expect((await call(t, "PUT", { positions: { a: { x: 1, y: 2 } } })).status).toBe(500);
    expect(readFileSync(join(dir, "graph-positions.json"), "utf8")).toBe("{not json");
  });
});

describe("graph positions store", () => {
  it("get() does not see a merge whose write failed", async () => {
    const s = createGraphPositionsStore(join(dir, "missing-dir", "x"));
    await s.merge({ a: { x: 1, y: 1 } }).catch(() => undefined);
    expect(await s.get()).toEqual({});
  });

  it("keeps positions across a restart and keeps both of two concurrent merges", async () => {
    const a = createGraphPositionsStore(dir);
    await Promise.all([a.merge({ a: { x: 1, y: 1 } }), a.merge({ b: { x: 2, y: 2 } })]);
    const b = createGraphPositionsStore(dir);
    expect(await b.get()).toEqual({ a: { x: 1, y: 1 }, b: { x: 2, y: 2 } });
  });

  it("returns a copy that callers cannot use to change the store", async () => {
    const s = createGraphPositionsStore(dir);
    await s.merge({ a: { x: 1, y: 1 } });
    (await s.get()).z = { x: 9, y: 9 };
    expect(await s.get()).toEqual({ a: { x: 1, y: 1 } });
  });

  it("writes the merged map as bare JSON with no trailing newline, and loads a hand-written file", async () => {
    const s = createGraphPositionsStore(dir);
    await s.merge({ a: { x: 1, y: 2 } });
    await s.merge({ b: { x: 3.5, y: -4 } });
    expect(readFileSync(join(dir, "graph-positions.json"), "utf8")).toBe('{"a":{"x":1,"y":2},"b":{"x":3.5,"y":-4}}');
    writeFileSync(join(dir, "graph-positions.json"), '{ "z": { "x": 7, "y": 8 } }\n');
    expect(await createGraphPositionsStore(dir).get()).toEqual({ z: { x: 7, y: 8 } });
  });
});
