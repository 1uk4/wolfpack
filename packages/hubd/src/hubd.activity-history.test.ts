/** GET /v1/activity/history: the merged reader behind a route; the owner sees every workspace, a worker token only its subscribed ones. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, type HubServer } from "./server.js";
import { seedFixture } from "./testing/fixture.js";
import { OP, registerWolfOnHost, seedTokens } from "./testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const ev = (id: string, verb: string, wolf: string, domain: string, ts: number) => ({ v: 1, id, pack: "", ts, ttlMs: 60_000, actor: { kind: "wolf", wolf }, verb, domain });
const post = (h: HubServer, headers: Record<string, string>, events: unknown[]) =>
  fetch(h.url + "/v1/activity", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ v: 1, events }) });

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-activity-history-"));
  tmp.push(dir);
  seedFixture(dir);
  seedTokens(dir);
  const h = await createHubServer({ dataDir: dir });
  servers.push(h);
  for (const d of ["alpha", "beta"]) await fetch(h.url + "/v1/registry/domains", { method: "POST", headers: { "Content-Type": "application/json", ...OP }, body: JSON.stringify({ name: d }) });
  const wa = await registerWolfOnHost(h, OP, "wa", "ha", { domains: ["alpha"] });
  const wb = await registerWolfOnHost(h, OP, "wb", "hb", { domains: ["beta"] });
  const t = Date.now();
  await post(h, wa, [ev("e1", "shipped", "wa", "alpha", t - 2000)]);
  await post(h, wb, [ev("e2", "bound", "wb", "beta", t - 1000)]);
  await post(h, wa, [ev("e3", "bound", "wa", "alpha", t - 500)]);
  const get = (q: string, headers: Record<string, string>) => fetch(h.url + "/v1/activity/history" + q, { headers });
  return { h, wa, wb, get };
}
// The fixture hub also has work-ledger rows; these tests look at the activity-store rows only.
const ids = async (r: Response) => ((await r.json()) as { items: { id: string; source: string; workspace?: string }[] }).items.filter((x) => x.source === "activity").map((x) => `${x.id}@${x.workspace}`);

describe("GET /v1/activity/history", () => {
  it("owner sees every workspace newest first; a worker token only its subscribed workspace", async () => {
    const { get, wa } = await setup();
    expect(await ids(await get("", OP))).toEqual(["e3@alpha", "e2@beta", "e1@alpha"]);
    expect(await ids(await get("", wa))).toEqual(["e3@alpha", "e1@alpha"]);
    expect(await ids(await get("?workspace=beta", OP))).toEqual(["e2@beta"]);
  });

  it("answers a foreign workspace exactly like a missing one", async () => {
    const { get, wa } = await setup();
    const foreign = await get("?workspace=beta", wa);
    const missing = await get("?workspace=nope", wa);
    expect(foreign.status).toBe(200);
    expect(await foreign.json()).toEqual({ items: [], next: null });
    expect(await missing.json()).toEqual({ items: [], next: null });
  });

  it("pages with a cursor and rejects an unknown query key", async () => {
    const { get } = await setup();
    const first = (await (await get("?limit=1&actor=wa", OP)).json()) as { items: { id: string }[]; next: string };
    expect(first.items.map((r) => r.id)).toEqual(["e3"]);
    expect(await ids(await get(`?limit=1&actor=wa&cursor=${first.next}`, OP))).toEqual(["e1@alpha"]);
    expect((await get("?bogus=1", OP)).status).toBe(400);
  });
});
