import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWorkItem, forgetWorkRead, recentWorkItem } from "../index.js";

const ID = "work-wolfpack-share001";
const ITEM = { id: ID, kind: "task", domain: "wolfpack", title: "Demo", stage: "shipped" };
let server: Server | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  forgetWorkRead(ID);
  server?.closeAllConnections();
  server?.close();
});

async function start() {
  const held: ServerResponse[] = [];
  const state = { hold: false };
  const answer = (res: ServerResponse) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ item: ITEM, body: "" }));
  server = createServer((_req, res) => void (state.hold ? held.push(res) : answer(res)));
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const hub = { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "one" };
  const now = Date.now.bind(Date);
  const clock = { skew: 0 };
  vi.spyOn(Date, "now").mockImplementation(() => now() + clock.skew);
  const release = () => vi.waitFor(() => expect(held.length).toBeGreaterThan(0)).then(() => held.splice(0).forEach(answer));
  return { hub, state, clock, release };
}

describe("a shared read of a work item", () => {
  it("is used for 3 s after the hub answered, then not", async () => {
    const { hub, clock } = await start();
    await fetchWorkItem(ID, hub);
    clock.skew = 2500;
    expect(await recentWorkItem(hub, ID)).toMatchObject({ title: "Demo" });
    clock.skew = 3500;
    expect(await recentWorkItem(hub, ID)).toBeUndefined();
  });

  it("is waited for only until 1.5 s after it started, and hands on the late answer", async () => {
    const { hub, state, clock, release } = await start();
    state.hold = true;
    void fetchWorkItem(ID, hub);
    clock.skew = 1600;
    const read = await recentWorkItem(hub, ID);
    await release();
    await expect((read as { late: Promise<unknown> }).late).resolves.toMatchObject({ title: "Demo" });
  });

  it("that timed out is not waited for again, until a fresh read replaces it", { timeout: 15_000 }, async () => {
    const { hub, state } = await start();
    state.hold = true;
    expect(await fetchWorkItem(ID, hub)).toMatchObject({ kind: "error", timedOut: true });
    const read = (await recentWorkItem(hub, ID)) as { late: Promise<unknown> };
    await expect(read.late).resolves.toBeUndefined();
    state.hold = false;
    expect(await fetchWorkItem(ID, hub)).toMatchObject({ kind: "ok" });
    expect(await recentWorkItem(hub, ID)).toMatchObject({ title: "Demo" });
  });

  it("is not handed to another identity", async () => {
    const { hub } = await start();
    await fetchWorkItem(ID, hub);
    expect(await recentWorkItem({ ...hub, token: "two" }, ID)).toBeUndefined();
    expect(await recentWorkItem(hub, ID)).toMatchObject({ title: "Demo" });
  });
});
