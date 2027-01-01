import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubEventsTargetFrom, watchApprovals, type ApprovedRequest } from "./hub-events.js";

let server: Server | undefined;
let stop: (() => void) | undefined;
afterEach(async () => {
  stop?.();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
});

/** A hub whose event stream sends these data frames, then stays open. */
async function hubSending(frames: unknown[]) {
  server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "tok" };
}

/** A hub that answers the n-th connection with the n-th script (the last repeats): an error status, or one frame then a clean close. */
async function hubScripted(...conns: ({ status: number } | { frame: unknown })[]) {
  const times: number[] = [];
  server = createServer((_req, res) => {
    const c = conns[Math.min(times.length, conns.length - 1)]!;
    times.push(Date.now());
    if ("status" in c) {
      res.writeHead(c.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: c.status === 401 ? "unauthenticated" : "invalid_request", message: "no", requestId: "r" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`data: ${JSON.stringify(c.frame)}\n\n`);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { target: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "tok" }, times };
}

describe("watchApprovals stream liveness", () => {
  it("reports the stream alive on a keepalive and not alive once the connection ends", async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(": ka\n\n");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const seen: boolean[] = [];
    stop = watchApprovals(
      { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "tok" },
      () => {},
      () => {},
      { onAlive: (a) => seen.push(a) },
    );
    await vi.waitFor(() => expect(seen.slice(0, 2)).toEqual([true, false]));
  });
});

describe("watchApprovals reconnect loop", () => {
  it("waits twice, then four times, then eight times the base between failed connections", async () => {
    const { target, times } = await hubScripted({ status: 400 });
    stop = watchApprovals(
      target,
      () => {},
      () => {},
      { retryMs: 30 },
    );
    await vi.waitFor(() => expect(times.length).toBeGreaterThanOrEqual(4), { timeout: 3000 });
    const gaps = times.slice(1, 4).map((t, i) => t - times[i]!);
    expect(gaps[0]).toBeGreaterThanOrEqual(55);
    expect(gaps[1]).toBeGreaterThanOrEqual(115);
    expect(gaps[2]).toBeGreaterThanOrEqual(235);
  });

  it("starts counting failures afresh after a frame arrives, so the next failure is logged again", async () => {
    const { target, times } = await hubScripted({ status: 400 }, { status: 400 }, { frame: { type: "noop" } }, { status: 400 });
    const logs: string[] = [];
    stop = watchApprovals(
      target,
      () => {},
      (l) => logs.push(l),
      { retryMs: 10 },
    );
    await vi.waitFor(() => expect(times.length).toBeGreaterThanOrEqual(6), { timeout: 3000 });
    expect(logs).toHaveLength(2);
  });

  it("a rejected token (401) is logged once and not retried every few seconds", async () => {
    const { target, times } = await hubScripted({ status: 401 });
    const logs: string[] = [];
    stop = watchApprovals(
      target,
      () => {},
      (l) => logs.push(l),
      { retryMs: 10 },
    );
    await vi.waitFor(() => expect(logs.length).toBe(1), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(times).toHaveLength(1);
  });
});

describe("watchApprovals", () => {
  it("hands over typed work.graduated and approved archive/reassign decisions, once", async () => {
    const at = "2026-12-01T10:00:00.000Z";
    const actor = { kind: "owner", id: "dev1" };
    const target = await hubSending([
      {
        id: "ab12cd34:1",
        type: "request.decided",
        at,
        workspace: "wp",
        actor,
        data: { requestId: "req-1", itemId: "work-wp-aaa", kind: "graduate", decision: "approved" },
      },
      { id: "ab12cd34:2", type: "work.graduated", at, workspace: "wp", actor, data: { itemId: "work-wp-aaa", date: "2026-12-01", contributionIds: ["t1"] } },
      {
        id: "ab12cd34:3",
        type: "request.decided",
        at,
        workspace: "wp",
        actor,
        data: { requestId: "req-2", itemId: "work-wp-bbb", kind: "archive", decision: "approved" },
      },
      {
        id: "ab12cd34:4",
        type: "request.decided",
        at,
        workspace: "wp",
        actor,
        data: { requestId: "req-3", itemId: "work-wp-ccc", kind: "reassign", decision: "rejected" },
      },
      { id: "ab12cd34:5", type: "work.graduated", at, workspace: "wp", actor, data: { itemId: "work-wp-ddd", date: "2026-12-01", contributionIds: [] } },
    ]);
    const seen: ApprovedRequest[] = [];
    stop = watchApprovals(target, (r) => void seen.push(r));
    await vi.waitFor(() => expect(seen.length).toBe(3), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 200));
    expect(seen.map((r) => [r.itemId, r.kind, r.domain])).toEqual([
      ["work-wp-aaa", "graduate", "wp"],
      ["work-wp-bbb", "archive", "wp"],
      ["work-wp-ddd", "graduate", "wp"],
    ]);
  });

  it("skips v1 envelope frames (string id, typed data) and still hands over the approval after them", async () => {
    const at = "2026-12-01T10:00:00.000Z";
    const actor = { kind: "system", id: "hub" };
    const target = await hubSending([
      { id: "ab12cd34:1", type: "pack.revision", at, actor, data: { revision: 2, previous: 1 } },
      { id: "ab12cd34:2", type: "presence.changed", at, actor, data: { subject: "acme", kind: "machine", online: true, focus: null } },
      { id: "ab12cd34:3", type: "work.graduated", at, workspace: "wp", actor, data: { itemId: "work-wp-ccc", date: "2026-12-01", contributionIds: [] } },
    ]);
    const seen: ApprovedRequest[] = [];
    stop = watchApprovals(target, (r) => void seen.push(r));
    await vi.waitFor(() => expect(seen.map((r) => r.itemId)).toEqual(["work-wp-ccc"]), { timeout: 3000 });
  });
});

describe("events missed while away", () => {
  it("reports the pack skills as changed when the hub says resync", async () => {
    const target = await hubSending([{ type: "resync", id: 7, at: "2026-12-01T10:00:00.000Z" }]);
    const changed = vi.fn();
    stop = watchApprovals(target, () => {}, undefined, { onPackSkillsChanged: changed });
    await vi.waitFor(() => expect(changed).toHaveBeenCalled(), { timeout: 3000 });
  });

  it("asks for a resync when it has no resume point, and reports it", async () => {
    const cursors: (string | undefined)[] = [];
    server = createServer((req, res) => {
      cursors.push(req.headers["last-event-id"] as string | undefined);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ type: "resync", id: 7, at: "2026-12-01T10:00:00.000Z" })}\n\n`);
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const missed = vi.fn();
    stop = watchApprovals({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "tok" }, () => {}, undefined, { onResync: missed });
    await vi.waitFor(() => expect(missed).toHaveBeenCalled(), { timeout: 3000 });
    expect(cursors[0]).toBe("0:0");
  });

  it("keeps its resume point when the stream is started again", async () => {
    const cursors: (string | undefined)[] = [];
    server = createServer((req, res) => {
      cursors.push(req.headers["last-event-id"] as string | undefined);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // one frame, then empty answers: the client's own stream gives up and the watcher starts a new one
      res.end(cursors.length === 1 ? 'id: ab12cd34:9\ndata: {"type":"noop"}\n\n' : "");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    stop = watchApprovals({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "tok" }, () => {}, undefined, { retryMs: 10 });
    await vi.waitFor(() => expect(cursors.length).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    expect(cursors[2]).toBe("ab12cd34:9");
  });
});

describe("hubEventsTargetFrom", () => {
  const work = { endpoint: "http://work.test/", token: "wt" };
  it("uses WOLFPACK_HUB_URL with its token", () => {
    expect(hubEventsTargetFrom({ WOLFPACK_HUB_URL: " http://hub.test ", WOLFPACK_HUB_TOKEN: " ht " }, work)).toEqual({ url: "http://hub.test", token: "ht" });
  });
  it("ignores a hub URL without a token and falls back to the Work endpoint (trailing slash stripped) with the Work token", () => {
    expect(hubEventsTargetFrom({ WOLFPACK_HUB_URL: "http://hub.test" }, work)).toEqual({ url: "http://work.test", token: "wt" });
  });
  it("is undefined without a hub token and without a complete Work endpoint", () => {
    expect(hubEventsTargetFrom({ WOLFPACK_HUB_URL: "http://hub.test" })).toBeUndefined();
    expect(hubEventsTargetFrom({}, { endpoint: "http://work.test" })).toBeUndefined();
    expect(hubEventsTargetFrom({}, { token: "wt" })).toBeUndefined();
  });
});
