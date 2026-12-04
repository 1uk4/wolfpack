/** The needs-you aggregate (decision 0072): fan-out answers in, one sorted, scoped, paged list out. */
import { describe, expect, it } from "vitest";
import { createNeedsYou, type WolfAnswer } from "./needs-you.js";

const card = (threadId: string, callId: string, raisedAt: string, title?: string) => ({
  callId, threadId, raisedAt, card: { tool: "ask", ...(title ? { title } : {}), fields: [{ id: "q", kind: "text", label: "Which one?" }] },
});
const thread = (id: string, title: string, parentThreadId?: string) => ({ id, wolf: "x", kind: "home", title, ...(parentThreadId ? { parentThreadId } : {}) });
const request = (id: string, status: string, kind: string, workId: string, requestedAt: string) => ({ id, workId, kind, status, requestedAt, requestedBy: { wolf: "a" }, preview: null, target: null });

function setup(o: { answers?: Record<string, WolfAnswer>; unavailable?: string[]; requests?: unknown[]; now?: () => number } = {}) {
  let t = 1_000_000;
  const state = { answers: o.answers ?? {}, unavailable: o.unavailable ?? [], requests: o.requests ?? [] };
  const reads = { n: 0 };
  const ny = createNeedsYou({
    readWolves: async () => { reads.n++; return { answers: new Map(Object.entries(state.answers)), unavailable: state.unavailable, wolves: [...new Set([...Object.keys(state.answers), ...state.unavailable])] }; },
    pendingRequests: () => state.requests as never,
    now: o.now ?? (() => t),
  });
  return { ny, state, reads, tick: (ms: number) => { t += ms; } };
}
const owner = { all: true } as const;

describe("needs-you aggregate", () => {
  it("lists cards, approvals and conflicts oldest first with key as the tie-break, and counts them", async () => {
    const { ny } = setup({
      answers: { luna: { cards: [card("t1", "c2", "2026-12-01T10:00:00Z"), card("t1", "c1", "2026-12-01T10:00:00Z", "Pick a name")], threads: [thread("t1", "Naming")] } },
      requests: [request("r1", "pending", "graduate", "work-wolfpack-AAA", "2026-12-01T09:00:00Z"), request("r2", "pending", "conflict", "work-wolfpack-BBB", "2026-12-01T11:00:00Z"), request("r3", "approved", "archive", "work-wolfpack-CCC", "2026-12-01T08:00:00Z")],
    });
    const out = await ny.read(owner, {});
    expect(out.items.map((i) => i.key)).toEqual(["approval:r1", "card:luna:t1:c1", "card:luna:t1:c2", "conflict:r2"]);
    expect(out.counts).toEqual({ total: 4, card: 2, approval: 1, conflict: 1 });
    expect(out.items[1]).toMatchObject({ kind: "card", headline: "Pick a name", wolf: "luna", threadTitle: "Naming" });
    expect(out.items[2]!.headline).toBe("Which one?");
    expect(out.items[0]).toMatchObject({ kind: "approval", workId: "work-wolfpack-AAA", requestId: "r1" });
  });

  it("walks a sub-agent's card up to its host thread and survives a parent cycle", async () => {
    const { ny } = setup({
      answers: { luna: { cards: [card("sub", "c1", "2026-12-01T10:00:00Z"), card("a", "c2", "2026-12-01T10:01:00Z")], threads: [thread("home", "Home"), thread("mid", "Mid", "home"), thread("sub", "Sub", "mid"), thread("a", "A", "b"), thread("b", "B", "a")] } },
    });
    const out = await ny.read(owner, {});
    expect(out.items[0]).toMatchObject({ threadId: "sub", hostThreadId: "home", hostTitle: "Home" });
    expect(out.items[1]!.threadId).toBe("a");
    expect(out.items[1]!.hostThreadId).toBe("b");
  });

  it("serves a wolf that stops answering from its last good answer for 60 s, names it in stale, then drops its cards", async () => {
    const { ny, state, tick } = setup({ answers: { luna: { cards: [card("t1", "c1", "2026-12-01T10:00:00Z")], threads: [] } } });
    expect((await ny.read(owner, {})).stale).toEqual([]);
    state.answers = {};
    state.unavailable = ["luna"];
    tick(30_000);
    const mid = await ny.read(owner, {});
    expect(mid.stale).toEqual(["luna"]);
    expect(mid.items.map((i) => i.key)).toEqual(["card:luna:t1:c1"]);
    tick(31_000);
    const late = await ny.read(owner, {});
    expect(late.stale).toEqual(["luna"]);
    expect(late.items).toEqual([]);
  });

  it("forgets the cache of a wolf that left the registry", async () => {
    const { ny, state } = setup({ answers: { luna: { cards: [card("t1", "c1", "2026-12-01T10:00:00Z")], threads: [] } } });
    await ny.read(owner, {});
    state.answers = {};
    state.unavailable = [];
    expect((await ny.read(owner, {})).items).toEqual([]);
    state.unavailable = ["luna"];
    expect((await ny.read(owner, {})).items).toEqual([]);
  });

  it("shows a non-owner only the wolves and workspaces it can read, and counts only those", async () => {
    const { ny } = setup({
      answers: { luna: { cards: [card("t1", "c1", "2026-12-01T10:00:00Z")], threads: [] }, rex: { cards: [card("t2", "c1", "2026-12-01T10:00:00Z")], threads: [] } },
      requests: [request("r1", "pending", "graduate", "work-wolfpack-AAA", "2026-12-01T09:00:00Z"), request("r2", "pending", "archive", "work-spot-BBB", "2026-12-01T09:30:00Z")],
    });
    const out = await ny.read({ all: false, wolf: (n) => n === "luna", domain: (d) => d === "spot" }, {});
    expect(out.items.map((i) => i.key)).toEqual(["approval:r2", "card:luna:t1:c1"]);
    expect(out.counts).toEqual({ total: 2, card: 1, approval: 1, conflict: 0 });
  });

  it("pages over the sorted order with a cursor while counts cover everything", async () => {
    const { ny } = setup({ answers: { luna: { cards: ["1", "2", "3", "4", "5"].map((n) => card("t", `c${n}`, `2026-12-01T10:0${n}:00Z`)), threads: [] } } });
    const p1 = await ny.read(owner, { limit: 2 });
    expect(p1.items.map((i) => i.callId)).toEqual(["c1", "c2"]);
    expect(p1.counts.total).toBe(5);
    const p2 = await ny.read(owner, { limit: 2, cursor: p1.nextCursor });
    expect(p2.items.map((i) => i.callId)).toEqual(["c3", "c4"]);
    const p3 = await ny.read(owner, { limit: 2, cursor: p2.nextCursor });
    expect(p3.items.map((i) => i.callId)).toEqual(["c5"]);
    expect(p3.nextCursor).toBeUndefined();
  });
});
