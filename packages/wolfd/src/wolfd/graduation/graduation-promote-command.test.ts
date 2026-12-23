/** F9d: the hub's deferred promote (the graduation.promote command's wolfd route) runs the promote pass once per item, however the wolf hears of the graduation. */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMemoryActions, unregisterMemoryActions, type MemoryActions } from "../../memory/actions.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

const stops: Array<() => Promise<void>> = [];
const streams = new Set<ServerResponse>();
let hub: Server | undefined;
let work: Server | undefined;
afterEach(async () => {
  while (stops.length) await stops.pop()!();
  for (const s of streams) s.end();
  streams.clear();
  for (const s of [hub, work])
    if (s)
      await new Promise<void>((r) => {
        s.closeAllConnections();
        s.close(() => r());
      });
  hub = work = undefined;
});

async function boot(
  withHook = true,
): Promise<{ w: TestWolf; calls: string[]; archivedSeen: string[][]; fail: { on: boolean }; off: () => void; register: () => void }> {
  hub = createServer((req, res) => {
    if (!(req.url ?? "").startsWith("/v1/events")) {
      res.statusCode = 404;
      return void res.end();
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": open\n\n");
    streams.add(res);
  });
  work = createServer((req, res) => {
    const id = decodeURIComponent((req.url ?? "").split("?")[0]!.split("/").pop() ?? "");
    res.setHeader("content-type", "application/json");
    // The children read (partOf=<feature>): one archived child under prom0004.
    if ((req.url ?? "").includes("partOf=")) {
      const parent = new URL(req.url!, "http://x").searchParams.get("partOf");
      return void res.end(
        JSON.stringify({
          items:
            parent === "work-wolfpack-prom0004"
              ? [{ id: "work-wolfpack-arch0001", title: "A", kind: "task", domain: "wolfpack", dependsOn: [], stage: "done", partOf: parent, archived: true }]
              : [],
        }),
      );
    }
    res.end(JSON.stringify({ item: { id, stage: "build", kind: "feature", domain: "wolfpack", dependsOn: [], title: "T", graduated: null }, body: "" }));
  });
  await new Promise<void>((r) => hub!.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => work!.listen(0, "127.0.0.1", r));
  const w = await startTestWolf({
    script: [],
    env: {
      WOLFPACK_HUB_URL: `http://127.0.0.1:${(hub.address() as AddressInfo).port}`,
      WOLFPACK_HUB_TOKEN: "h",
      WORK_ENDPOINT: `http://127.0.0.1:${(work.address() as AddressInfo).port}`,
      WORK_TOKEN: "t",
    },
  });
  stops.push(() => w.stop());
  const calls: string[] = [];
  const archivedSeen: string[][] = [];
  const fail = { on: false };
  const actions = {
    promoteEnabled: true,
    isBusy: () => false,
    consolidate: async () => ({}),
    promote: () => ({ status: "already_running", jobId: "x" }),
    onGraduationApproved: async (id: string, archived: string[]) => {
      calls.push(id);
      archivedSeen.push(archived);
      if (fail.on) throw new Error("promote exploded");
    },
  } as unknown as MemoryActions;
  const register = () => registerMemoryActions(w.wolf.config.den, actions);
  if (withHook) register();
  return { w, calls, archivedSeen, fail, register, off: () => unregisterMemoryActions(w.wolf.config.den, actions) };
}

const promote = async (w: TestWolf, workId: string) => {
  const r = await fetch(`${w.url}/v1/wolves/testwolf/work/graduation/promote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workId }),
  });
  return { status: r.status, body: (await r.json()) as { status?: string } };
};

describe("graduation.promote on the wolf", () => {
  it("runs the promote pass once per item: a redelivery is 'already', a throwing promote still counts as handled", async () => {
    const { w, calls, fail, off } = await boot();
    expect(await promote(w, "work-wolfpack-prom0001")).toEqual({ status: 200, body: { status: "started" } });
    expect(await promote(w, "work-wolfpack-prom0001")).toEqual({ status: 200, body: { status: "already" } });
    fail.on = true;
    expect((await promote(w, "work-wolfpack-prom0002")).body.status).toBe("started"); // the failure is logged by the wolf, not thrown at the hub
    await vi.waitFor(() => expect(calls).toEqual(["work-wolfpack-prom0001", "work-wolfpack-prom0002"]));
    expect((await promote(w, "work-wolfpack-prom0002")).body.status).toBe("already"); // not retried
    expect(calls).toHaveLength(2);
    off();
  });

  it("does not run again for an item the live work.graduated event already handled", async () => {
    const { w, calls, off } = await boot();
    await vi.waitFor(() => expect(streams.size).toBe(1), { timeout: 5000 });
    for (const s of streams)
      s.write(
        `id: 1\ndata: ${JSON.stringify({ id: "ab12cd34:1", type: "work.graduated", at: "2026-12-01T10:00:00.000Z", workspace: "wolfpack", actor: { kind: "owner", id: "dev1" }, data: { itemId: "work-wolfpack-prom0003", date: "2026-12-01", contributionIds: [] } })}\n\n`,
      );
    await vi.waitFor(() => expect(calls).toEqual(["work-wolfpack-prom0003"]), { timeout: 5000 });
    expect((await promote(w, "work-wolfpack-prom0003")).body.status).toBe("already");
    expect(calls).toHaveLength(1);
    off();
  });

  it("answers an error while the wolf cannot promote yet, so the hub keeps the marker; the promote runs once the hook is there", async () => {
    const { w, calls, register, off } = await boot(false);
    expect((await promote(w, "work-wolfpack-prom0005")).status).toBe(409); // memory_unavailable: not a 200, so workerd fails the command and the hub keeps its marker
    expect(calls).toEqual([]);
    register();
    expect(await promote(w, "work-wolfpack-prom0005")).toEqual({ status: 200, body: { status: "started" } });
    await vi.waitFor(() => expect(calls).toEqual(["work-wolfpack-prom0005"]));
    off();
  });

  it("promotes the same archived descendants when the command claims the item before the live event", async () => {
    const { w, archivedSeen, off } = await boot();
    await promote(w, "work-wolfpack-prom0004");
    await vi.waitFor(() => expect(archivedSeen).toEqual([["work-wolfpack-arch0001"]]));
    off();
  });
});
