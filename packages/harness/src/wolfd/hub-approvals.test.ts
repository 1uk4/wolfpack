import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchApprovals, type ApprovedRequest } from "./hub-approvals.js";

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
    if ("status" in c) { res.writeHead(c.status, { "Content-Type": "application/json" }); res.end(JSON.stringify({ code: "x", message: "no" })); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`data: ${JSON.stringify(c.frame)}\n\n`);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { target: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "tok" }, times };
}

describe("watchApprovals reconnect loop", () => {
  it("waits twice, then four times, then eight times the base between failed connections", async () => {
    const { target, times } = await hubScripted({ status: 400 });
    stop = watchApprovals(target, () => {}, () => {}, { retryMs: 30 });
    await vi.waitFor(() => expect(times.length).toBeGreaterThanOrEqual(4), { timeout: 3000 });
    const gaps = times.slice(1, 4).map((t, i) => t - times[i]!);
    expect(gaps[0]).toBeGreaterThanOrEqual(55);
    expect(gaps[1]).toBeGreaterThanOrEqual(115);
    expect(gaps[2]).toBeGreaterThanOrEqual(235);
  });

  it("starts counting failures afresh after a frame arrives, so the next failure is logged again", async () => {
    const { target, times } = await hubScripted({ status: 400 }, { status: 400 }, { frame: { type: "noop" } }, { status: 400 });
    const logs: string[] = [];
    stop = watchApprovals(target, () => {}, (l) => logs.push(l), { retryMs: 10 });
    await vi.waitFor(() => expect(times.length).toBeGreaterThanOrEqual(6), { timeout: 3000 });
    expect(logs).toHaveLength(2);
  });

  it("a rejected token (401) is logged once and not retried every few seconds", async () => {
    const { target, times } = await hubScripted({ status: 401 });
    const logs: string[] = [];
    stop = watchApprovals(target, () => {}, (l) => logs.push(l), { retryMs: 10 });
    await vi.waitFor(() => expect(logs.length).toBe(1), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(times).toHaveLength(1);
  });
});

describe("watchApprovals", () => {
  it("hands over an approved graduate request and a direct work-graduated event alike, and ignores pending and non-graduate ones", async () => {
    const target = await hubSending([
      { type: "work-request-changed", requestId: "req-1", itemId: "work-wp-aaa", kind: "graduate", status: "pending" },
      { type: "work-request-changed", requestId: "req-2", itemId: "work-wp-bbb", kind: "graduate", status: "approved", domain: "wp" },
      { type: "work-graduated", itemId: "work-wp-ccc", domain: "wp", via: "card" },
    ]);
    const seen: ApprovedRequest[] = [];
    stop = watchApprovals(target, (r) => void seen.push(r));
    await vi.waitFor(() => expect(seen.length).toBe(2), { timeout: 3000 });
    expect(seen.map((r) => [r.itemId, r.kind, r.status, r.domain])).toEqual([
      ["work-wp-bbb", "graduate", "approved", "wp"],
      ["work-wp-ccc", "graduate", "approved", "wp"],
    ]);
  });

  it("hands over typed work.graduated and approved archive/reassign decisions, once even when the legacy twin follows", async () => {
    const at = "2026-12-01T10:00:00.000Z";
    const actor = { kind: "owner", id: "dev1" };
    const target = await hubSending([
      { id: "ab12cd34:1", type: "request.decided", at, workspace: "wp", actor, data: { requestId: "req-1", itemId: "work-wp-aaa", kind: "graduate", decision: "approved" } },
      { id: "ab12cd34:2", type: "work.graduated", at, workspace: "wp", actor, data: { itemId: "work-wp-aaa", date: "2026-12-01", contributionIds: ["t1"] } },
      { type: "work-request-changed", requestId: "req-1", itemId: "work-wp-aaa", kind: "graduate", status: "approved", domain: "wp" },
      { id: "ab12cd34:3", type: "request.decided", at, workspace: "wp", actor, data: { requestId: "req-2", itemId: "work-wp-bbb", kind: "archive", decision: "approved" } },
      { id: "ab12cd34:4", type: "request.decided", at, workspace: "wp", actor, data: { requestId: "req-3", itemId: "work-wp-ccc", kind: "reassign", decision: "rejected" } },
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
      { type: "work-graduated", itemId: "work-wp-ccc", domain: "wp", via: "card" },
    ]);
    const seen: ApprovedRequest[] = [];
    stop = watchApprovals(target, (r) => void seen.push(r));
    await vi.waitFor(() => expect(seen.map((r) => r.itemId)).toEqual(["work-wp-ccc"]), { timeout: 3000 });
  });
});
