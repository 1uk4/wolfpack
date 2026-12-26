/** GET /v1/models: the hub's model catalog (work-wolfpack-H1bKCYW). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelCatalogSchema, type PackFile } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../server.js";
import { writePack } from "../ports/pack-file.js";
import { mintOperatorToken, mintWorkerToken, bearer, seedTokens } from "../testing/tokens.js";

let dir = "";
let hub: HubServer;

const pack = (): PackFile => ({
  version: 1,
  revision: 0,
  pack: { id: "demo", name: "demo", owner: "owner" },
  devices: [],
  machines: { acme: { roles: ["worker"], channel: "stable" } },
  keys: {},
  plugins: {},
  channels: {},
  wolves: { alpha: { machine: "acme", status: "active", budget: { mode: "none" }, plugins: [] } },
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-models-"));
  await writePack(dir, pack(), { expectRevision: 0 });
  seedTokens(dir, ["acme"]);
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30 });
});
afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (headers?: Record<string, string>) => fetch(hub.url + "/v1/models", { headers });

describe("hubd model catalog", () => {
  it("serves the built-in catalog: every row has provider, id and label, ids are unique per provider, and exactly one row is the default", async () => {
    const res = await get(bearer(mintOperatorToken(dir)));
    expect(res.status).toBe(200);
    const body = ModelCatalogSchema.parse(await res.json());
    expect(body.source).toBe("builtin");
    expect(body.models.length).toBeGreaterThan(0);
    expect(new Set(body.models.map((m) => `${m.provider}/${m.id}`)).size).toBe(body.models.length);
    expect(body.models.filter((m) => m.default)).toHaveLength(1);
    expect(body.models.find((m) => m.id === "claude-sonnet-5-5")).toMatchObject({ provider: "anthropic", contextWindow: 1_000_000 });
  });

  it("needs a token, and a machine (worker) token may read it", async () => {
    expect((await get()).status).toBe(401);
    expect((await get(bearer(mintWorkerToken(dir, "acme")))).status).toBe(200);
  });
});

describe("model catalog route", () => {
  it("?wolf= on the route reaches the catalog: with no presence report the wolf's machine is unknown", async () => {
    const body = ModelCatalogSchema.parse(await (await fetch(hub.url + "/v1/models?wolf=alpha&cb=1", { headers: bearer(mintOperatorToken(dir)) })).json());
    expect(body.models.every((m) => m.reachable === false && m.reason === "machine-unknown")).toBe(true);
  });
});
