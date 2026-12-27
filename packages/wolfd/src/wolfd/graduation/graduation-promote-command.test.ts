/** F9d: the hub's deferred promote (the graduation.promote command's wolfd route) runs the promote pass once per item, however the wolf hears of the graduation. */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFocusStore } from "../adapters/focus-store.js";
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
  graduated.clear();
  workDown.on = false;
});

/** Items the fake Work API reports as graduated, and a switch that makes it fail every request. */
const graduated = new Set<string>();
const workDown = { on: false };

async function boot(
  withHook = true,
  root?: string,
): Promise<{ w: TestWolf; calls: string[]; archivedSeen: string[][]; fail: { on: boolean }; off: () => void; register: () => void }> {
  hub ??= createServer((req, res) => {
    if (!(req.url ?? "").startsWith("/v1/events")) {
      res.statusCode = 404;
      return void res.end();
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": open\n\n");
    streams.add(res);
  });
  work ??= createServer((req, res) => {
    const id = decodeURIComponent((req.url ?? "").split("?")[0]!.split("/").pop() ?? "");
    res.setHeader("content-type", "application/json");
    if (workDown.on) {
      res.statusCode = 503;
      return void res.end("{}");
    }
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
    res.end(
      JSON.stringify({
        item: { id, stage: "build", kind: "feature", domain: "wolfpack", dependsOn: [], title: "T", graduated: graduated.has(id) ? "2026-12-01" : null },
        body: "",
      }),
    );
  });
  if (!hub.listening) await new Promise<void>((r) => hub!.listen(0, "127.0.0.1", r));
  if (!work.listening) await new Promise<void>((r) => work!.listen(0, "127.0.0.1", r));
  const w = await startTestWolf({
    script: [],
    ...(root ? { root } : {}),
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

const feature = async (w: TestWolf, workItemId: string) => (await w.client.createThread!("testwolf", { kind: "feature", workItemId })).id;
const isClosed = async (w: TestWolf, id: string) => (await w.client.getThread(id)).closed === true;

/** The live route: the hub's `work.graduated` frame on the event stream. */
async function announce(itemId: string): Promise<void> {
  await vi.waitFor(() => expect(streams.size).toBe(1), { timeout: 5000 });
  for (const s of streams)
    s.write(
      `id: 1\ndata: ${JSON.stringify({ id: "ab12cd34:1", type: "work.graduated", at: "2026-12-01T10:00:00.000Z", workspace: "wolfpack", actor: { kind: "owner", id: "dev1" }, data: { itemId, date: "2026-12-01", contributionIds: [] } })}\n\n`,
    );
}

describe("a graduation closes the feature thread by any route", () => {
  it("closes it, and its archived descendants' threads, from the deferred command alone", async () => {
    const { w, off } = await boot();
    const own = await feature(w, "work-wolfpack-prom0004");
    const child = await feature(w, "work-wolfpack-arch0001");
    expect(await promote(w, "work-wolfpack-prom0004")).toEqual({ status: 200, body: { status: "started" } });
    expect(await isClosed(w, own)).toBe(true);
    expect(await isClosed(w, child)).toBe(true);
    expect(createFocusStore(w.wolf.config.den).get(own)).toBeNull();
    off();
  });

  it("closes on the live event even with the thread focused on a child task, and the later command changes nothing", async () => {
    const { w, calls, off } = await boot();
    const own = await feature(w, "work-wolfpack-live0001");
    createFocusStore(w.wolf.config.den).set(own, {
      workspace: "wolfpack",
      itemId: "work-wolfpack-task0001",
      featureId: "work-wolfpack-live0001",
      since: new Date().toISOString(),
    });
    await announce("work-wolfpack-live0001");
    await vi.waitFor(async () => expect(await isClosed(w, own)).toBe(true), { timeout: 5000 });
    const before = await w.client.getThread(own);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect((await promote(w, "work-wolfpack-live0001")).body.status).toBe("already");
    expect((await w.client.getThread(own)).closedReason).toBe(before.closedReason);
    expect(calls).toHaveLength(1);
    off();
  });

  it("stays closed when the live event follows the command", async () => {
    const { w, calls, off } = await boot();
    const own = await feature(w, "work-wolfpack-late0001");
    await promote(w, "work-wolfpack-late0001");
    const reason = (await w.client.getThread(own)).closedReason;
    expect(reason).toMatch(/graduated/);
    await announce("work-wolfpack-late0001");
    await new Promise((r) => setTimeout(r, 200));
    expect((await w.client.getThread(own)).closedReason).toBe(reason);
    expect(calls).toHaveLength(1);
    off();
  });

  it("closes a thread still open when the item was already promoted", async () => {
    const { w, off } = await boot();
    await promote(w, "work-wolfpack-done0001");
    const own = await feature(w, "work-wolfpack-done0001");
    expect((await promote(w, "work-wolfpack-done0001")).body.status).toBe("already");
    expect(await isClosed(w, own)).toBe(true);
    off();
  });
});

describe("a thread left open on a graduated item", () => {
  async function restart(hubAnswers: boolean) {
    const root = mkdtempSync(join(tmpdir(), "grad-stuck-"));
    stops.push(async () => rmSync(root, { recursive: true, force: true }));
    const first = await boot(false, root);
    const own = await feature(first.w, "work-wolfpack-stuck001");
    await stops.pop()!(); // stop the first wolf (root is kept)
    graduated.add("work-wolfpack-stuck001");
    workDown.on = !hubAnswers;
    const second = await boot(false, root);
    return { w: second.w, own };
  }

  it("comes back closed after a restart", async () => {
    const { w, own } = await restart(true);
    expect(await isClosed(w, own)).toBe(true);
  });

  it("closes once the hub answers, when it did not at start-up", async () => {
    const { w, own } = await restart(false);
    expect((await w.client.listThreads("testwolf", { all: true })).find((t) => t.id === own)?.closed).toBeFalsy();
    workDown.on = false;
    await vi.waitFor(async () => expect((await w.client.listThreads("testwolf", { all: true })).find((t) => t.id === own)?.closed).toBe(true), {
      timeout: 10_000,
    });
  }, 20_000);
});
