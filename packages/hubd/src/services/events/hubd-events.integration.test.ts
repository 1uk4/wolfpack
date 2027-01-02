import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEventBus, type EventView } from "./events.js";
import { createHubServer, type HubOptions, type HubServer } from "../../server.js";
import { FIXTURE_DOMAIN, seedFixture } from "../../testing/fixture.js";
import { OP, bearer, mintWorkerToken, seedTokens } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});
const mk = () => {
  const d = mkdtempSync(join(tmpdir(), "hubd-events-"));
  tmp.push(d);
  return d;
};
async function start(extra: Partial<HubOptions> = {}, dir = mk(), seed = true) {
  if (seed) seedFixture(dir);
  seedTokens(dir);
  const h = await createHubServer({ dataDir: dir, ...extra });
  servers.push(h);
  return h;
}
const create = (h: HubServer, domain = FIXTURE_DOMAIN) =>
  fetch(h.url + "/v1/work", {
    method: "POST",
    headers: { ...OP, "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "task", domain, title: "t", assignee: "howler" }),
  }).then((r) => r.json() as Promise<{ id: string }>);

type Frame = { id?: string; data: any };
/** Open /v1/events; `next(n)` resolves the next n data frames (comments skipped). */
async function open(h: HubServer, headers: Record<string, string> = {}, query = "") {
  const ctl = new AbortController();
  const res = await fetch(h.url + "/v1/events" + query, { headers: { ...OP, ...headers }, signal: ctl.signal });
  if (res.status !== 200) return { res, next: async () => [] as Frame[], close: () => ctl.abort() };
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const next = async (n: number): Promise<Frame[]> => {
    const out: Frame[] = [];
    while (out.length < n) {
      const i = buf.indexOf("\n\n");
      if (i < 0) {
        const r = await reader.read();
        if (r.done) throw new Error("stream ended");
        buf += dec.decode(r.value, { stream: true });
        continue;
      }
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const d = /^data: (.*)$/m.exec(chunk);
      if (d) out.push({ id: /^id: (.*)$/m.exec(chunk)?.[1], data: JSON.parse(d[1]) });
    }
    return out;
  };
  return { res, next, close: () => ctl.abort() };
}
/** The first frame of a connect with a cursor from no boot: a resync whose id names this hub's boot and current seq. */
async function cursorNow(h: HubServer): Promise<{ boot: string; seq: number }> {
  const s = await open(h, { "Last-Event-ID": "zz:0" });
  const [f] = await s.next(1);
  s.close();
  const [boot, seq] = f.id!.split(":");
  return { boot, seq: Number(seq) };
}
const SYS = { kind: "system", id: "hub" } as const;
const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));

describe("hubd /v1/events", () => {
  it("requires the API key", async () => {
    const h = await start();
    expect((await fetch(h.url + "/v1/events")).status).toBe(401);
  });

  it("emits kb.changed (with domain) through emitKbChanged", async () => {
    const h = await start();
    const s = await open(h);
    h.emitKbChanged(["a", "b"], "d");
    h.emitKbChanged(["c"]);
    const [x, y] = await s.next(2);
    expect(x.data).toMatchObject({ type: "kb.changed", entryIds: ["a", "b"], domain: "d" });
    expect(y.data.domain).toBeUndefined();
    s.close();
  });

  it("work.changed carries the item's domain", async () => {
    const h = await start();
    const s = await open(h);
    const { id } = await create(h);
    const frames = await s.next(1);
    expect(frames[0].data).toMatchObject({ type: "work.changed", itemId: expect.any(String), domain: FIXTURE_DOMAIN });
    expect(id).toBeTruthy();
    s.close();
  });

  it("one write that appends several ledger events yields consecutive ids, in ledger order", async () => {
    const h = await start({}, mk(), false);
    const s = await open(h);
    const { id } = await create(h, "fresh");
    const patch = await fetch(h.url + `/v1/work/${id}`, {
      method: "PATCH",
      headers: { ...OP, "Content-Type": "application/json" },
      body: JSON.stringify({ ops: [{ title: "renamed" }, { successCriteria: "done when x" }] }),
    });
    expect(patch.status).toBe(200);
    // The create and the batch's two ledger events, each followed by its typed twin (F7-7: work.created, then ONE work.updated for the batch).
    // The first work write also announces graph.changed {work-item} (one frame: the burst after it is coalesced).
    const got = await s.next(6);
    expect(got.map((f) => Number(String(f.id).split(":")[1]))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(got.filter((f) => f.data.type === "graph.changed").map((f) => f.data.data.kinds)).toEqual([["work-item"]]);
    expect(got.filter((f) => f.data.type === "work.changed").map((f) => f.data.itemId)).toEqual([id, id, id]);
    expect(got.filter((f) => f.data.actor && f.data.type !== "graph.changed").map((f) => f.data.type)).toEqual(["work.created", "work.updated"]);
    s.close();
  });

  describe("resync and cursors", () => {
    it("empty hub: a stale cursor answers resync with id <boot>:0, and that id resumes at event 1", async () => {
      const h = await start();
      const s = await open(h, { "Last-Event-ID": "zz:7" });
      const [r] = await s.next(1);
      expect(r.data).toMatchObject({ type: "resync", id: 0 });
      expect(r.id).toMatch(/^[0-9a-f]+:0$/);
      s.close();
      const { id } = await create(h);
      const again = await open(h, { "Last-Event-ID": r.id! });
      const [e] = await again.next(1);
      expect(e.data).toMatchObject({ type: "work.changed", id: 1 });
      expect(id).toBeTruthy();
      again.close();
    });

    it("a malformed cursor and a cursor ahead of the hub both answer resync", async () => {
      const h = await start();
      await create(h);
      const { boot } = await cursorNow(h);
      for (const cursor of ["garbage", "12", `${boot}:9999`, `${boot}:-1`]) {
        const s = await open(h, { "Last-Event-ID": cursor });
        const [f] = await s.next(1);
        expect(f.data.type, cursor).toBe("resync");
        s.close();
      }
    });

    it("?from= works, and an empty Last-Event-ID header falls back to it", async () => {
      const h = await start();
      const { boot } = await cursorNow(h);
      await create(h);
      await create(h);
      const q = await open(h, {}, `?from=${boot}:0`);
      const [a] = await q.next(1);
      expect(a.data).toMatchObject({ type: "work.changed", id: 1 });
      q.close();
      const both = await open(h, { "Last-Event-ID": " " }, `?from=${boot}:0`);
      expect((await both.next(1))[0].data.id).toBe(1);
      both.close();
    });

    it("no cursor = live only", async () => {
      const h = await start();
      await create(h);
      const s = await open(h);
      h.emitKbChanged(["x"]);
      expect((await s.next(1))[0].data.type).toBe("kb.changed");
      s.close();
    });

    it("a cursor inside the buffer after an overflow replays everything after it; an evicted one resyncs", async () => {
      const h = await start({ eventBufferSize: 3 });
      const { boot } = await cursorNow(h);
      for (let i = 1; i <= 6; i++) h.emitKbChanged([`e${i}`]); // seq 1..6, buffer keeps 4,5,6
      const inside = await open(h, { "Last-Event-ID": `${boot}:3` }); // exactly first-1: gap-free
      expect((await inside.next(3)).map((f) => f.data.entryIds[0])).toEqual(["e4", "e5", "e6"]);
      inside.close();
      const partial = await open(h, { "Last-Event-ID": `${boot}:5` });
      expect((await partial.next(1)).map((f) => f.data.entryIds[0])).toEqual(["e6"]);
      partial.close();
      const evicted = await open(h, { "Last-Event-ID": `${boot}:2` });
      expect((await evicted.next(1))[0].data).toMatchObject({ type: "resync", id: 6 });
      evicted.close();
    });
  });

  it("a ledger diff that cannot be taken broadcasts resync to live clients, with the current id", async () => {
    const dir = mk();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await start({}, dir, false);
    const s = await open(h);
    h.emitKbChanged(["pre"]); // seq 1
    await s.next(1);
    // Make `ledger` a file so statting the ledger fails with ENOTDIR (not ENOENT): the size probe fails.
    rmSync(join(dir, "ledger"), { recursive: true, force: true });
    writeFileSync(join(dir, "ledger"), "x");
    await create(h, "d").catch(() => {});
    const [r] = await s.next(1);
    expect(r.data).toMatchObject({ type: "resync", id: 2 }); // seq 1 was the last event; the gap marker takes 2
    expect(r.id).toMatch(/:2$/);
    expect(log).toHaveBeenCalled();
    s.close();
  });

  it("after a lost diff, a reconnect with a cursor at or before the gap resyncs; one after the gap replays normally", async () => {
    const dir = mk();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await start({}, dir, false);
    const { boot } = await cursorNow(h);
    h.emitKbChanged(["a"]); // seq 1
    h.emitKbChanged(["b"]); // seq 2
    const live = await open(h, { "Last-Event-ID": `${boot}:1` });
    expect((await live.next(1))[0].data.entryIds).toEqual(["b"]); // replays normally before any gap
    rmSync(join(dir, "ledger"), { recursive: true, force: true });
    writeFileSync(join(dir, "ledger"), "x");
    await create(h, "d").catch(() => {}); // probe fails -> broadcast resync, gapSeq = 2
    const [r] = await live.next(1);
    expect(r.data).toMatchObject({ type: "resync", id: 3 });
    live.close();
    // The old cursor (1, and 2 itself) lies at or before the gap: resync, not a buffer replay.
    for (const c of [1, 2]) {
      const again = await open(h, { "Last-Event-ID": `${boot}:${c}` });
      expect((await again.next(1))[0].data.type, `cursor ${c}`).toBe("resync");
      again.close();
    }
    // The resync's own id (3) is past the gap: reconnecting with it does not resync again, and replays what follows.
    const after = await open(h, { "Last-Event-ID": r.id! });
    h.emitKbChanged(["c"]); // seq 4
    expect((await after.next(1))[0].data).toMatchObject({ type: "kb.changed", entryIds: ["c"], id: 4 });
    after.close();
    const post = await open(h, { "Last-Event-ID": `${boot}:4` });
    h.emitKbChanged(["d"]);
    expect((await post.next(1))[0].data.entryIds).toEqual(["d"]);
    post.close();
  });

  it("the stream cap refuses with 409 busy (the protocol has no 429), and frees a slot on disconnect", async () => {
    const h = await start({ maxEventStreams: 2 });
    const a = await open(h);
    const b = await open(h);
    const c = await open(h);
    expect(c.res.status).toBe(409);
    expect((await c.res.json()) as { code: string; retryable: boolean }).toMatchObject({ error: { code: "busy" } });
    a.close();
    let ok = false;
    for (let i = 0; i < 40 && !ok; i++) {
      await settle(50);
      const d = await open(h);
      ok = d.res.status === 200;
      d.close();
    }
    expect(ok).toBe(true);
    b.close();
  });

  it("close() with an open stream ends it and does not hang", async () => {
    const h = await start();
    const s = await open(h);
    h.emitKbChanged(["x"]);
    await s.next(1);
    const t0 = Date.now();
    await h.close();
    servers.splice(servers.indexOf(h), 1);
    expect(Date.now() - t0).toBeLessThan(2000);
    await expect(s.next(1)).rejects.toThrow(); // stream ended
  });
});

/** Frames a bus wrote to a fake response: [id, parsed data]. */
const framesOf = (res: { written: string[] }) =>
  res.written.flatMap((w) => {
    const d = /^data: (.*)$/m.exec(w);
    return d ? [[/^id: (.*)$/m.exec(w)?.[1], JSON.parse(d[1]!)] as [string | undefined, any]] : [];
  });

describe("event bus filters", () => {
  const attach = (
    bus: ReturnType<typeof createEventBus>,
    query: { types?: string[]; workspace?: string },
    cursor?: string,
    scope: EventView["scope"] = { kind: "device" },
    over = {},
  ) => {
    const res = fakeRes(over);
    bus.attach(res, cursor, undefined, { filter: query, scope });
    return res;
  };
  const types = (res: { written: string[] }) => framesOf(res).map(([, d]) => d.type);
  const sweep = { type: "sweep_finished", processed: 0, created: 0, merged: 0, rejected: 0, parked: 0, remaining: 0, durationMs: 0 } as const;

  it("types filters by exact type and by group wildcard", () => {
    const bus = createEventBus();
    const exact = attach(bus, { types: ["machine.online"] });
    const group = attach(bus, { types: ["kb.*"] });
    bus.emitKbChanged(["a"], "d1");
    bus.emitV1("machine.online", { machineId: "w" }, SYS);
    expect(framesOf(exact).map(([, d]) => d.type)).toEqual(["machine.online"]);
    expect(framesOf(group).map(([, d]) => d.type)).toEqual(["kb.changed"]);
  });

  it("workspace keeps that workspace and pack-wide events, drops other workspaces", () => {
    const bus = createEventBus();
    const s = attach(bus, { workspace: "d1" });
    bus.emitKbChanged(["other"], "d2");
    bus.emitKbChanged(["mine"], "d1");
    bus.emitV1("machine.online", { machineId: "w" }, SYS); // pack-wide
    bus.emit({ ...sweep }); // pack-wide
    bus.emit({ type: "work.changed", itemId: "work-a-1", event: "work.updated" }); // a work event without a domain is not pack-wide
    bus.emitKbChanged(["nodomain"]); // neither is a kb event without one
    expect(framesOf(s).map(([, d]) => d.entryIds ?? d.type)).toEqual([["mine"], "machine.online", "sweep_finished"]);
  });

  it("replay by Last-Event-ID honours the filter and sends no resync, also from a seq the client never saw", () => {
    const bus = createEventBus();
    bus.emitV1("machine.online", { machineId: "w" }, SYS); // 1
    bus.emitKbChanged(["a"], "d"); // 2
    bus.emitV1("machine.offline", { machineId: "w", lastSeenAt: null }, SYS); // 3
    bus.emitKbChanged(["b"], "d"); // 4
    const s = attach(bus, { types: ["kb.*"] }, `${bus.boot}:0`);
    expect(framesOf(s).map(([id, d]) => [id, d.type])).toEqual([
      [`${bus.boot}:2`, "kb.changed"],
      [`${bus.boot}:4`, "kb.changed"],
    ]);
    const t = attach(bus, { types: ["kb.*"] }, `${bus.boot}:3`); // 3 was filtered out for this client
    bus.emitV1("machine.online", { machineId: "w" }, SYS); // 5, filtered
    bus.emitKbChanged(["c"], "d"); // 6
    expect(framesOf(t).map(([id]) => id)).toEqual([`${bus.boot}:4`, `${bus.boot}:6`]);
  });

  it("classifies legacy events: request.*, work.stage-changed, kb.curated", () => {
    const bus = createEventBus();
    const req = attach(bus, { types: ["request.*"] });
    const stage = attach(bus, { types: ["work.stage-changed"] });
    const cur = attach(bus, { types: ["kb.curated"] });
    bus.emit({ type: "work-request-changed", requestId: "r", itemId: "i", kind: "archive", status: "pending" });
    bus.emit({ type: "work-request-changed", requestId: "r", itemId: "i", kind: "archive", status: "approved" });
    bus.emit({ type: "work.changed", itemId: "i", event: "work.staged", domain: "d" });
    bus.emit({ type: "work.changed", itemId: "i", event: "work.created", domain: "d" });
    bus.emit({ ...sweep });
    expect(framesOf(req).map(([, d]) => d.status)).toEqual(["pending", "approved"]);
    expect(framesOf(stage).map(([, d]) => d.event)).toEqual(["work.staged"]);
    expect(types(cur)).toEqual(["sweep_finished"]);
  });

  it("emits work.done for an item whose earlier stage the bus never saw", () => {
    const bus = createEventBus(); // no initialStages: the item is unknown
    const res = attach(bus, { types: ["work.done"] });
    bus.workAppended([{ type: "work.staged", id: "work-d-unseen01", to: "shipped" } as never]);
    expect(types(res)).toEqual(["work.done"]);
    bus.workAppended([{ type: "work.staged", id: "work-d-unseen01", to: "live" } as never]);
    expect(types(res)).toEqual(["work.done"]); // now known: done to done is not reaching done again
  });

  it("scope denies: machine scope gets no work event, an unmapped event reaches no one, a null scope only resync", () => {
    const bus = createEventBus();
    const machine = attach(bus, {}, undefined, { kind: "machine" });
    const nobody = attach(bus, {}, undefined, null);
    const owner = attach(bus, {});
    bus.emit({ type: "work.changed", itemId: "i", event: "work.created", domain: "d" });
    bus.emit({ type: "brand-new" } as never);
    bus.broadcastResync();
    expect(types(machine)).toEqual(["resync"]);
    expect(types(nobody)).toEqual(["resync"]);
    expect(types(owner)).toEqual(["work.changed", "resync"]); // not even the owner row allows an unmapped event
    const wolf = attach(bus, {}, undefined, { kind: "wolf" });
    bus.emit({ type: "brand-new" } as never);
    expect(types(wolf)).toEqual([]);
  });

  it("typed work and request events reach a wolf scope bound to their workspace and never a machine scope", () => {
    const bus = createEventBus();
    const wolf = attach(bus, {}, undefined, { kind: "wolf", workspaces: ["d1"] });
    const machine = attach(bus, {}, undefined, { kind: "machine" });
    bus.requestFiled({ id: "r1", workId: "i", kind: "graduate" }, "d1");
    bus.requestFiled({ id: "r2", workId: "j", kind: "archive" }, "d2");
    bus.requestDecided({ id: "r1", workId: "i", kind: "graduate", status: "approved" }, "d1");
    bus.workGraduated({ itemId: "i", contributionIds: ["t1"] }, "d1");
    expect(types(wolf)).toEqual(["request.created", "work.graduation-requested", "request.decided", "work.graduated"]);
    expect(types(machine)).toEqual([]);
  });

  it("a workspace-bound scope drops other workspaces and domainless work events", () => {
    const bus = createEventBus();
    const w = attach(bus, {}, undefined, { kind: "wolf", workspaces: ["d1"] });
    bus.emitKbChanged(["x"], "d2");
    bus.emitKbChanged(["y"], "d1");
    bus.emit({ type: "work.changed", itemId: "i", event: "work.updated" });
    bus.emitV1("machine.online", { machineId: "w" }, SYS);
    expect(framesOf(w).map(([, d]) => d.entryIds ?? d.type)).toEqual([["y"], "machine.online"]);
  });

  it("a filtered slow client is only destroyed by frames it would receive", () => {
    const bus = createEventBus();
    const slow = attach(bus, { types: ["kb.*"] }, undefined, { kind: "device" }, { writableLength: 2_000_000 });
    bus.emitV1("machine.online", { machineId: "w" }, SYS); // skipped: never reaches the back-pressure check
    expect(slow.destroyed).toBe(false);
    bus.emitKbChanged(["a"], "d");
    expect(slow.destroyed).toBe(true);
  });

  it("a client that connected without a cursor and got no event can still resume: what it missed is replayed", () => {
    const bus = createEventBus();
    bus.emitKbChanged(["before"], "d1");
    const first = attach(bus, {});
    const cursor = /^id: (.*)$/m.exec(first.written.join(""))?.[1];
    expect(cursor).toBe(`${bus.boot}:1`);
    expect(types(first)).toEqual([]);
    bus.emitKbChanged(["missed"], "d1");
    expect(framesOf(attach(bus, {}, cursor)).map(([, d]) => d.entryIds)).toEqual([["missed"]]);
  });

  it("an activity frame still reaches a type-filtered stream", () => {
    const bus = createEventBus();
    let push: (ev: unknown) => void = () => {};
    const res = fakeRes();
    bus.attach(
      res,
      undefined,
      { pack: "p", bus: { subscribe: (_p: string, fn: (ev: unknown) => void) => ((push = fn), () => {}) } as never },
      { filter: { types: ["usage.*"] }, scope: { kind: "device" } },
    );
    push({ kind: "thread" });
    expect(types(res)).toEqual(["pack.activity"]);
  });

  it("the keepalive advances a filtered client's cursor, so a reconnect after the buffer rolled does not resync", () => {
    vi.useFakeTimers();
    const bus = createEventBus({ bufferSize: 2 });
    const res = attach(bus, { types: ["kb.*"] });
    for (let i = 0; i < 5; i++) bus.emitV1("machine.online", { machineId: "w" }, SYS); // all skipped; the buffer now holds only 4 and 5
    expect(res.written.join("").match(/^id: .*$/gm)).toEqual([`id: ${bus.boot}:0`]);
    vi.advanceTimersByTime(20_000);
    const last = [...res.written.join("").matchAll(/^id: (.*)$/gm)].map((m) => m[1]).pop();
    expect(last).toBe(`${bus.boot}:5`);
    expect(res.written.join("")).not.toContain("data:");
    expect(types(attach(bus, { types: ["kb.*"] }, last))).toEqual([]); // no resync
    expect(types(attach(bus, { types: ["kb.*"] }, `${bus.boot}:0`))).toEqual(["resync"]); // the old cursor would have resynced
  });
});

describe("hubd /v1/events filters and scope", () => {
  it("resync is delivered whatever the filters", async () => {
    const h = await start();
    const s = await open(h, { "Last-Event-ID": "zz:0" }, "?types=usage.*&workspace=none");
    expect((await s.next(1))[0].data.type).toBe("resync");
    s.close();
  });

  it("a worker token streams (wolf scope) and a bad query is a 400", async () => {
    const dir = mk();
    const h = await start({}, dir);
    const w = await open(h, bearer(mintWorkerToken(dir, "h1")));
    h.emitKbChanged(["a"], "d");
    expect((await w.next(1))[0].data.type).toBe("kb.changed");
    w.close();
    expect((await fetch(h.url + "/v1/events?types=nope.*", { headers: OP })).status).toBe(400);
  });
});

/** A ServerResponse stand-in for bus-level tests. */
describe("graph.changed coalescing", () => {
  const kindsSent = (res: { written: string[] }) =>
    framesOf(res)
      .filter(([, d]) => d.type === "graph.changed")
      .map(([, d]) => d.data.kinds);
  const attachGraph = (bus: ReturnType<typeof createEventBus>) => {
    const res = fakeRes();
    bus.attach(res, undefined, undefined, { filter: { types: ["graph.changed"] }, scope: { kind: "device" } });
    return res;
  };

  it("sends each kind's trailing change when that kind's own window ends", () => {
    vi.useFakeTimers();
    const bus = createEventBus({ graphCoalesceMs: 1000 });
    const s = attachGraph(bus);
    bus.graphChanged(["wolf"]); // t=0, leading edge
    vi.advanceTimersByTime(300);
    bus.graphChanged(["hub"]); // t=300, leading edge
    vi.advanceTimersByTime(100);
    bus.graphChanged(["wolf", "hub"]); // t=400: both inside their windows (wolf until 1000, hub until 1300)
    vi.advanceTimersByTime(599);
    expect(kindsSent(s)).toEqual([["wolf"], ["hub"]]);
    vi.advanceTimersByTime(1); // t=1000
    expect(kindsSent(s)).toEqual([["wolf"], ["hub"], ["wolf"]]);
    vi.advanceTimersByTime(300); // t=1300
    expect(kindsSent(s)).toEqual([["wolf"], ["hub"], ["wolf"], ["hub"]]);
  });

  it("sends no pending change after the bus is closed", () => {
    vi.useFakeTimers();
    const bus = createEventBus({ graphCoalesceMs: 1000 });
    const s = attachGraph(bus);
    bus.graphChanged(["wolf"]);
    bus.graphChanged(["wolf"]); // pending
    bus.closeAll();
    vi.advanceTimersByTime(5000);
    expect(kindsSent(s)).toEqual([["wolf"]]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

function fakeRes(over: Partial<{ writableLength: number; write: (s: string) => boolean }> = {}) {
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writableLength: 0,
    written: [] as string[],
    writeHead: vi.fn(),
    write(s: string) {
      this.written.push(s);
      return true;
    },
    end() {
      this.writableEnded = true;
      this.emit("close");
    },
    destroy() {
      this.destroyed = true;
      this.emit("close");
    },
    ...over,
  });
  return res as typeof res & ServerResponse;
}

describe("event bus", () => {
  it("disconnect removes the subscriber and clears its keepalive timer", () => {
    vi.useFakeTimers();
    const bus = createEventBus();
    const res = fakeRes();
    bus.attach(res as unknown as ServerResponse, undefined);
    expect(bus.streamCount).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    res.emit("close");
    expect(bus.streamCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(res.listenerCount("close")).toBe(0);
    bus.emit({ type: "kb.changed", entryIds: ["x"] });
    expect(res.written.join("")).not.toContain("kb.changed");
  });

  it("a backed-up client is destroyed and the others keep receiving", () => {
    const bus = createEventBus();
    const slow = fakeRes({ writableLength: 2_000_000 });
    const fine = fakeRes();
    bus.attach(slow as unknown as ServerResponse, undefined);
    bus.attach(fine as unknown as ServerResponse, undefined);
    bus.emit({ type: "kb.changed", entryIds: ["x"] });
    expect(slow.destroyed).toBe(true);
    expect(bus.streamCount).toBe(1);
    expect(fine.written.join("")).toContain('"entryIds":["x"]');
  });

  it("a subscriber that throws is destroyed; the batch continues and the sequence has no gap", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bus = createEventBus();
    const bad = fakeRes({
      write(this: { written: string[] }, s: string) {
        if (s.startsWith("id:")) throw new Error("EPIPE");
        return true;
      },
    });
    const good = fakeRes();
    bus.attach(bad as unknown as ServerResponse, undefined);
    bus.attach(good as unknown as ServerResponse, undefined);
    bus.workAppended([
      { type: "created", id: "work-a-1111" },
      { type: "staged", id: "work-a-1111" },
    ]);
    expect(bad.destroyed).toBe(true);
    const ids = [...good.written.join("").matchAll(/^id: \w+:(\d+)$/gm)].map((m) => Number(m[1]));
    expect(ids).toEqual([0, 1, 2]);
  });
});
