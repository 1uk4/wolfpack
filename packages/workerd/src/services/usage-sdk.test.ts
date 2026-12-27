/** The SDK's usage ops against the real in-process hub (work-wolfpack-6usKzDV): the strict /v1/usage routes, through the client. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createV1Client } from "@wolfpack/client";
import { createHubServer, createTokenStore, type HubServer } from "@wolfpack/hubd";

const temps: string[] = [];
const hubs: HubServer[] = [];
afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const M = { calls: 2, input: 100, output: 50, cacheRead: 10, cacheWrite: 5, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 };

async function rig() {
  const dataDir = mkdtempSync(join(tmpdir(), "usage-sdk-hub-"));
  temps.push(dataDir);
  const hub = await createHubServer({ dataDir, port: 0, kbPollMs: 0, kbSettleMs: -1 });
  hubs.push(hub);
  const store = createTokenStore(dataDir);
  const op = store.redeem(store.mintPairingCode({ kind: "console" }).code, "op", "console");
  store.setOwner(op.tokenId, true);
  const machine = store.redeem(store.mintPairingCode({ kind: "worker", hostId: "alpha" }).code, "w", "worker", "alpha").token;
  const client = (token: string) => createV1Client({ baseUrl: hub.url, token });
  return { owner: client(op.token), machine: client(machine) };
}

describe("usage ops through the SDK", () => {
  it("a machine posts its own day, a re-post replaces it, and the owner reads rows (since/until, paging) and stats", async () => {
    const r = await rig();
    const row = { wolf: "ranger", step: "chat", ...M } as const;
    expect(await r.machine.usage.record({ body: { machine: "alpha", day: "2026-12-01", rows: [row, { ...row, step: "tidy" }] } })).toEqual({
      rows: 2,
      replaced: false,
    });
    expect(
      await r.machine.usage.record({
        body: {
          machine: "alpha",
          day: "2026-12-01",
          rows: [
            { ...row, calls: 7 },
            { ...row, step: "tidy" },
          ],
        },
      }),
    ).toEqual({ rows: 2, replaced: true });
    await r.machine.usage.record({ body: { machine: "alpha", day: "2026-12-02", rows: [row] } });

    const first = await r.owner.usage.list({ query: { since: "2026-12-01", until: "2026-12-02", limit: 2 } });
    expect(first.items.map((x) => `${x.day} ${x.step} ${x.calls}`)).toEqual(["2026-12-01 chat 7", "2026-12-01 tidy 2"]);
    const second = await r.owner.usage.list({ query: { since: "2026-12-01", until: "2026-12-02", limit: 2, cursor: first.next! } });
    expect(second.items.map((x) => x.day)).toEqual(["2026-12-02"]);
    expect(second.next).toBeNull();

    const stats = await r.owner.usage.stats({ query: { by: "step", since: "2026-12-02" } });
    expect(stats.groups).toEqual([{ key: "chat", ...M }]);
    expect(stats.total.calls).toBe(2);
  });

  it("a machine token cannot post another machine's day or read the totals", async () => {
    const r = await rig();
    await expect(r.machine.usage.record({ body: { machine: "bravo", day: "2026-12-01", rows: [] } })).rejects.toMatchObject({ code: "forbidden" });
    await expect(r.machine.usage.stats({ query: { by: "wolf" } })).rejects.toMatchObject({ code: "forbidden" });
  });
});
