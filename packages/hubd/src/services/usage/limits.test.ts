import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, type HubServer } from "../../server.js";
import { packSeeder } from "../../testing/pack-seed.js";
import { OP, bearer, seedTokens, workerTokenFor } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
async function start(dataDir?: string) {
  if (!dataDir) {
    dataDir = mkdtempSync(join(tmpdir(), "hubd-limits-"));
    tmp.push(dataDir);
    seedTokens(dataDir, ["alpha", "bravo"]);
  }
  const h = await createHubServer({ dataDir });
  servers.push(h);
  return { h, dataDir };
}
const reading = (account: string, readAt = new Date().toISOString(), usedPercent = 25) => ({
  provider: "acme",
  providerLabel: "Acme",
  account,
  plan: "Pro",
  status: "ok",
  readAt,
  limits: [{ id: "week", label: "Week", usedPercent, startsAt: null, resetsAt: null }],
});
const post = (h: HubServer, machine: string, readings: unknown[], headers = bearer(workerTokenFor(machine))) =>
  fetch(h.url + "/v1/limits", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ machine, readings }) });
const view = async (h: HubServer) => (await fetch(h.url + "/v1/limits", { headers: OP })).json();

describe("limits routes", () => {
  it("takes a post only from the machine's own token", async () => {
    const { h } = await start();
    expect((await post(h, "bravo", [reading("a1")], bearer(workerTokenFor("alpha")))).status).toBe(403);
    expect((await post(h, "alpha", [reading("a1")], OP)).status).toBe(403);
    expect((await post(h, "alpha", [reading("a1")], {} as typeof OP)).status).toBe(401);
    expect(await view(h)).toEqual({ entries: [] });
    expect((await fetch(h.url + "/v1/limits", { headers: bearer(workerTokenFor("alpha")) })).status).toBe(403);
    expect(await (await post(h, "alpha", [reading("a1")])).json()).toEqual({ readings: 1 });
  });

  it("merges machines on one account without naming the account or a machine, and keeps readings and keys over a restart", async () => {
    const { h, dataDir } = await start();
    await post(h, "alpha", [reading("acct-secret-1"), reading("acct-secret-2")]);
    await post(h, "bravo", [reading("acct-secret-1")]);
    const before = await view(h);
    expect(before.entries).toHaveLength(2);
    expect(new Set(before.entries.map((e: { key: string }) => e.key)).size).toBe(2);
    expect(JSON.stringify(before)).not.toMatch(/acct-secret|account|alpha|bravo/);
    await servers.pop()!.close();
    const again = (await start(dataDir)).h;
    expect(await view(again)).toEqual(before);
  });

  it("replaces a machine's readings on each post", async () => {
    const { h } = await start();
    await post(h, "alpha", [reading("a1"), reading("a2")]);
    await post(h, "alpha", []);
    expect(await view(h)).toEqual({ entries: [] });
  });

  it("does not let a future readAt outrank a later real reading", async () => {
    const { h } = await start();
    await post(h, "alpha", [reading("a1", "2099-01-01T00:00:00Z", 90)]);
    await post(h, "bravo", [reading("a1", new Date(Date.now() + 1).toISOString(), 30)]);
    expect((await view(h)).entries[0].limits[0].usedPercent).toBe(30);
  });

  it("leaves out the readings of a machine that left the pack", async () => {
    const { h } = await start();
    const pack = packSeeder(h.url, OP);
    await pack.must(pack.machine("alpha"), "add alpha");
    await pack.must(pack.machine("bravo"), "add bravo");
    await post(h, "alpha", [reading("a1")]);
    await post(h, "bravo", [{ ...reading("b1"), provider: "bolt" }]);
    await pack.must(pack.deleteMachine("bravo"), "remove bravo");
    expect((await view(h)).entries.map((e: { provider: string }) => e.provider)).toEqual(["acme"]);
  });

  it("refuses more than 32 readings", async () => {
    const { h } = await start();
    expect(
      (
        await post(
          h,
          "alpha",
          Array.from({ length: 33 }, (_, i) => reading(`a${i}`)),
        )
      ).status,
    ).toBe(400);
  });
});
