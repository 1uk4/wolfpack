/** The needs-you aggregate (decision 0072): fan-out answers in, one sorted, scoped, paged list out. */
import { describe, expect, it } from "vitest";
import { createNeedsYou, type WolfAnswer } from "./needs-you.js";

const card = (threadId: string, callId: string, raisedAt: string, title?: string) => ({
  callId,
  threadId,
  raisedAt,
  card: { tool: "ask", ...(title ? { title } : {}), fields: [{ id: "q", kind: "text", label: "Which one?" }] },
});
const thread = (id: string, title: string, parentThreadId?: string) => ({ id, wolf: "x", kind: "home", title, ...(parentThreadId ? { parentThreadId } : {}) });
const request = (id: string, status: string, kind: string, workId: string, requestedAt: string) => ({
  id,
  workId,
  kind,
  status,
  requestedAt,
  requestedBy: { wolf: "a" },
  preview: null,
  target: null,
});

function setup(
  o: {
    answers?: Record<string, WolfAnswer>;
    unavailable?: string[];
    requests?: unknown[];
    now?: () => number;
    titles?: Record<string, string>;
    slow?: boolean;
    decided?: Set<string>;
    asked?: Set<string>;
  } = {},
) {
  let t = 1_000_000;
  const state = { answers: o.answers ?? {}, unavailable: o.unavailable ?? [], requests: o.requests ?? [] };
  const reads = { n: 0 };
  const ny = createNeedsYou({
    titleOf: (ids) => new Map(ids.filter((id) => o.titles?.[id]).map((id) => [id, o.titles![id]!])),
    readWolves: async () => {
      reads.n++;
      if (o.slow) await new Promise((r) => setTimeout(r, 20));
      return {
        answers: new Map(Object.entries(state.answers)),
        unavailable: state.unavailable,
        wolves: [...new Set([...Object.keys(state.answers), ...state.unavailable])],
      };
    },
    pendingRequests: () => state.requests as never,
    decidedMessages: () => o.decided ?? new Set(),
    toolAskIds: () => o.asked ?? new Set(),
    now: o.now ?? (() => t),
  });
  return {
    ny,
    state,
    reads,
    tick: (ms: number) => {
      t += ms;
    },
  };
}
const owner = { all: true } as const;

describe("needs-you aggregate", () => {
  it("lists cards, approvals and conflicts oldest first with key as the tie-break, and counts them", async () => {
    const { ny } = setup({
      answers: {
        luna: { cards: [card("t1", "c2", "2026-12-01T10:00:00Z"), card("t1", "c1", "2026-12-01T10:00:00Z", "Pick a name")], threads: [thread("t1", "Naming")] },
      },
      requests: [
        request("r1", "pending", "graduate", "work-wolfpack-AAA", "2026-12-01T09:00:00Z"),
        request("r2", "pending", "conflict", "work-wolfpack-BBB", "2026-12-01T11:00:00Z"),
        request("r3", "approved", "archive", "work-wolfpack-CCC", "2026-12-01T08:00:00Z"),
      ],
    });
    const out = await ny.read(owner, {});
    expect(out.items.map((i) => i.key)).toEqual(["approval:r1", "card:luna:t1:c1", "card:luna:t1:c2", "conflict:r2"]);
    expect(out.counts).toEqual({ total: 4, card: 2, approval: 1, conflict: 1, loop: 0 });
    expect(out.items[1]).toMatchObject({ kind: "card", headline: "Pick a name", wolf: "luna", threadTitle: "Naming" });
    expect(out.items[2]!.headline).toBe("Which one?");
    expect(out.items[0]).toMatchObject({ kind: "approval", workId: "work-wolfpack-AAA", requestId: "r1" });
  });

  it("counts a promoted message once, as the request, and keeps the card of one that was not promoted", async () => {
    const row = (callId: string, messageId: string) => ({
      callId,
      threadId: "home",
      raisedAt: "2026-12-01T10:00:00Z",
      card: { tool: "message_wolf", fields: [], meta: { row: "message", messageId } },
    });
    const { ny } = setup({
      answers: { alpha: { cards: [row("c1", "msg-1"), row("c2", "msg-2")], threads: [thread("home", "Home")] } },
      requests: [{ id: "r1", kind: "message", status: "pending", messageId: "msg-1", from: "alpha", to: "beta", requestedAt: "2026-12-01T11:00:00Z" }],
    });
    const out = await ny.read(owner, { include: "message" });
    expect(out.items.map((i) => i.key)).toEqual(["card:alpha:home:c2", "approval:r1"]);
    expect(out.counts).toMatchObject({ total: 2, card: 1, approval: 1 });
    // A caller who cannot see the request keeps the card.
    expect((await ny.read({ all: false, wolf: () => true }, {})).items.map((i) => i.key)).toEqual(["card:alpha:home:c1", "card:alpha:home:c2"]);
  });

  it("drops the card of a message decided since the wolf last answered", async () => {
    const decided = new Set<string>();
    const row = {
      callId: "c1",
      threadId: "home",
      raisedAt: "2026-12-01T10:00:00Z",
      card: { tool: "message_wolf", fields: [], meta: { row: "message", messageId: "msg-1" } },
    };
    const { ny, reads } = setup({ decided, answers: { alpha: { cards: [row], threads: [thread("home", "Home")] } } });
    expect((await ny.read(owner, {})).counts.card).toBe(1);
    decided.add("msg-1");
    expect((await ny.read(owner, {})).items).toEqual([]);
    expect(reads.n).toBe(1);
  });

  it("walks a sub-agent's card up to its host thread and survives a parent cycle", async () => {
    const { ny } = setup({
      answers: {
        luna: {
          cards: [card("sub", "c1", "2026-12-01T10:00:00Z"), card("a", "c2", "2026-12-01T10:01:00Z")],
          threads: [thread("home", "Home"), thread("mid", "Mid", "home"), thread("sub", "Sub", "mid"), thread("a", "A", "b"), thread("b", "B", "a")],
        },
      },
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
    const { ny, state, tick } = setup({ answers: { luna: { cards: [card("t1", "c1", "2026-12-01T10:00:00Z")], threads: [] } } });
    await ny.read(owner, {});
    tick(2_000);
    state.answers = {};
    state.unavailable = [];
    expect((await ny.read(owner, {})).items).toEqual([]);
    state.unavailable = ["luna"];
    tick(2_000);
    expect((await ny.read(owner, {})).items).toEqual([]);
  });

  it("shares one fan-out between concurrent reads and for 1.5 s after, then reads again", async () => {
    const { ny, reads, tick } = setup({ slow: true, answers: { luna: { cards: [], threads: [] } } });
    await Promise.all([ny.read(owner, {}), ny.read({ all: false, wolf: () => true, domain: () => true }, {}), ny.read(owner, {})]);
    expect(reads.n).toBe(1);
    tick(1_000);
    await ny.read(owner, {});
    expect(reads.n).toBe(1);
    tick(600);
    await ny.read(owner, {});
    expect(reads.n).toBe(2);
  });

  it("rejects a cursor it did not issue with invalid_request", async () => {
    const { ny } = setup();
    await expect(ny.read(owner, { cursor: "not-a-cursor" })).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("carries the work item's real title on an approval row and in its headline", async () => {
    const { ny } = setup({
      titles: { "work-wolfpack-AAA": "Retire the old relay" },
      requests: [
        request("r1", "pending", "archive", "work-wolfpack-AAA", "2026-12-01T09:00:00Z"),
        request("r2", "pending", "graduate", "work-wolfpack-ZZZ", "2026-12-01T09:01:00Z"),
      ],
    });
    const out = await ny.read(owner, {});
    expect(out.items[0]).toMatchObject({ title: "Retire the old relay", headline: "archive approval: Retire the old relay" });
    expect(out.items[1]!.title).toBeUndefined();
    expect(out.items[1]!.headline).toBe("graduate approval: work-wolfpack-ZZZ");
  });

  it("shows a non-owner only the wolves and workspaces it can read, and counts only those", async () => {
    const { ny } = setup({
      answers: {
        luna: { cards: [card("t1", "c1", "2026-12-01T10:00:00Z")], threads: [] },
        rex: { cards: [card("t2", "c1", "2026-12-01T10:00:00Z")], threads: [] },
      },
      requests: [
        request("r1", "pending", "graduate", "work-wolfpack-AAA", "2026-12-01T09:00:00Z"),
        request("r2", "pending", "archive", "work-docs-BBB", "2026-12-01T09:30:00Z"),
      ],
    });
    const out = await ny.read({ all: false, wolf: (n) => n === "luna", domain: (d) => d === "docs" }, {});
    expect(out.items.map((i) => i.key)).toEqual(["approval:r2", "card:luna:t1:c1"]);
    expect(out.counts).toEqual({ total: 2, card: 1, approval: 1, conflict: 0, loop: 0 });
  });

  it("shows a loop item only to callers who may see its domain", async () => {
    const mk = () =>
      createNeedsYou({
        readWolves: async () => ({ answers: new Map(), unavailable: [], wolves: [] }),
        pendingRequests: () => [],
        titleOf: () => new Map([["work-docs-L1", "digest"]]),
        loopAttention: () => [{ workId: "work-docs-L1", runId: "r1", raisedAt: "2026-12-01T09:00:00Z", text: "approve it" }],
        loopRun: (w, r) => (w === "work-docs-L1" && r === "r1" ? { wolf: "wolf-a", threadId: "t9" } : undefined),
      });
    const seen = await mk().read({ all: false, domain: (d) => d === "docs" }, {});
    expect(seen.items.map((i) => i.key)).toEqual(["loop:work-docs-L1"]);
    expect(seen.items[0]).toMatchObject({ wolf: "wolf-a", threadId: "t9" });
    const hidden = await mk().read({ all: false, domain: (d) => d === "other" }, {});
    expect(hidden.items).toEqual([]);
    expect(hidden.counts.loop).toBe(0);
  });

  it("leaves wolf and threadId off a loop entry whose run is gone", async () => {
    const ny = createNeedsYou({
      readWolves: async () => ({ answers: new Map(), unavailable: [], wolves: [] }),
      pendingRequests: () => [],
      loopAttention: () => [{ workId: "work-docs-L1", runId: "old", raisedAt: "2026-12-01T09:00:00Z", text: "approve it" }],
      loopRun: () => undefined,
    });
    const got = await ny.read({ all: true }, {});
    expect(got.items).toHaveLength(1);
    expect(got.items[0]).not.toHaveProperty("threadId");
    expect(got.items[0]).not.toHaveProperty("wolf");
  });

  it("pages over the sorted order with a cursor while counts cover everything", async () => {
    const { ny } = setup({ answers: { luna: { cards: ["1", "2", "3", "4", "5"].map((n) => card("t", `c${n}`, `2026-12-01T10:0${n}:00Z`)), threads: [] } } });
    const p1 = await ny.read(owner, { limit: 2 });
    expect(p1.items.map((i) => i.callId)).toEqual(["c1", "c2"]);
    expect(p1.counts.total).toBe(5);
    const p2 = await ny.read(owner, { limit: 2, cursor: p1.next! });
    expect(p2.items.map((i) => i.callId)).toEqual(["c3", "c4"]);
    const p3 = await ny.read(owner, { limit: 2, cursor: p2.next! });
    expect(p3.items.map((i) => i.callId)).toEqual(["c5"]);
    expect(p3.next).toBeNull();
  });
});

describe("needs-you of a computer that is offline", () => {
  const at = "2026-12-01T09:00:00Z";
  const offlineFor = (state: { answers: object; unavailable: string[] }) => {
    state.answers = {};
    state.unavailable = ["a"];
  };

  it("keeps listing its cards past 60 s for a client that asks with held=1, and counts only what each client gets", async () => {
    const { ny, state, tick } = setup({ answers: { a: { cards: [card("t1", "c1", at)], threads: [thread("t1", "Naming")] } } });
    await ny.read(owner, {});
    offlineFor(state);
    tick(3_600_000);
    const held = await ny.read(owner, { held: "1" });
    expect(held.items.map((i) => [i.key, i.threadTitle])).toEqual([["card:a:t1:c1", "Naming"]]);
    expect([held.counts.total, held.stale]).toEqual([1, ["a"]]);
    const plain = await ny.read(owner, {});
    expect([plain.items, plain.counts.total]).toEqual([[], 0]);
  });

  it("lists the graduate requests its graduation card offers, and not the card", async () => {
    const offer = (callId: string, values: string[]) => ({
      callId,
      threadId: "t1",
      raisedAt: at,
      card: { tool: "task_graduate", fields: [{ id: "picked", kind: "multi", label: "Pick", options: values.map((value) => ({ value, label: value })) }] },
    });
    const { ny, state, tick } = setup({
      answers: { a: { cards: [offer("pick", ["work-wolfpack-AAA"]), offer("other", ["work-wolfpack-BBB"])], threads: [] } },
      requests: [request("r1", "pending", "graduate", "work-wolfpack-AAA", "2026-12-01T09:00:05Z")],
    });
    await ny.read(owner, {});
    offlineFor(state);
    tick(2_000);
    expect((await ny.read(owner, { held: "1" })).items.map((i) => i.key)).toEqual(["card:a:t1:other", "card:a:t1:pick"]);
    tick(60_000);
    const out = await ny.read(owner, { held: "1" });
    expect(out.items.map((i) => i.key)).toEqual(["card:a:t1:other", "approval:r1"]);
    expect((await ny.read(owner, {})).items.map((i) => i.key)).toEqual(["approval:r1"]);
  });
});

describe("needs-you tool calls", () => {
  it("drops a wolf's card for a call the hub lists, and keeps another wolf's card that names the same id", async () => {
    const asking = (callId: string) => ({
      callId,
      threadId: "t1",
      raisedAt: "2026-01-01T00:00:00.000Z",
      card: { tool: "ask", fields: [], meta: { row: "tool-ask", askId: "ask-1" } },
    });
    const { ny } = setup({
      answers: { a: { cards: [asking("c1")], threads: [] }, b: { cards: [asking("c2")], threads: [] } },
      asked: new Set(["a:ask-1"]),
    });
    expect((await ny.read({ all: true }, { include: "tool_call" })).items.map((i) => i.wolf)).toEqual(["b"]);
  });
});

describe("needs-you approval rows and their threads", () => {
  const at = "2026-12-01T09:00:00Z";
  const filed = (id: string, kind: string, workId: string, thread?: string) => ({
    ...request(id, "pending", kind, workId, at),
    requestedBy: { wolf: "a", ...(thread ? { thread } : {}) },
  });
  const threads = [thread("a/home", "Home"), thread("a/t1", "Feature", "a/home"), { ...thread("a/old", "Done"), closed: true }];
  const answers = { a: { cards: [], threads } };
  const threadOf = (i: { wolf?: string; threadId?: string; threadTitle?: string; hostThreadId?: string; hostTitle?: string } | undefined) => [
    i?.wolf,
    i?.threadId,
    i?.threadTitle,
    i?.hostThreadId,
    i?.hostTitle,
  ];

  it("names the thread of a graduate, archive, message or tool call row only when it is listed and open", async () => {
    const { ny, reads } = setup({
      answers,
      requests: [
        filed("r1", "graduate", "work-wolfpack-AAA", "a/t1"),
        filed("r2", "archive", "work-wolfpack-BBB", "a/old"),
        filed("r3", "archive", "work-wolfpack-CCC", "a/gone"),
        filed("r4", "archive", "work-wolfpack-DDD"),
        { ...filed("r5", "message", "", "a/home"), workId: undefined, from: "a", to: "b", messageId: "m1", text: "hi" },
        { ...filed("r6", "tool_call", "", "a/gone"), workId: undefined, ask: { action: { wolf: "a", service: "posthog", tool: "query" } } },
      ],
    });
    const rows = new Map((await ny.read(owner, { include: "tool_call" })).items.map((i) => [i.requestId, i]));
    expect(threadOf(rows.get("r1"))).toEqual(["a", "a/t1", "Feature", "a/home", "Home"]);
    expect(threadOf(rows.get("r5"))).toEqual(["a", "a/home", "Home", undefined, undefined]);
    for (const rid of ["r2", "r3", "r4"]) expect(threadOf(rows.get(rid))).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(threadOf(rows.get("r6"))).toEqual(["a", undefined, undefined, undefined, undefined]);
    expect(reads.n).toBe(1);
  });

  it("gives no thread data to a caller who may not see the wolf", async () => {
    const { ny } = setup({ answers, requests: [filed("r1", "graduate", "work-wolfpack-AAA", "a/t1")] });
    const out = await ny.read({ all: false, wolf: () => false, domain: () => true }, {});
    expect(out.items.map((i) => threadOf(i))).toEqual([[undefined, undefined, undefined, undefined, undefined]]);
  });

  const picker = (values: string[], extra: Record<string, unknown> = {}) => ({
    callId: "pick",
    threadId: "a/t1",
    raisedAt: at,
    card: { tool: "task_graduate", fields: [{ id: "picked", kind: "multi", label: "Pick", options: values.map((value) => ({ value, label: value })) }] },
    ...extra,
  });
  const ids = ["work-wolfpack-AAA", "work-wolfpack-BBB", "work-wolfpack-CCC"];

  it("keeps a graduate request filed less than 5 s after the card that offers its item, which answering that card would not approve", async () => {
    const requests = [
      { ...filed("r1", "graduate", ids[0]!), requestedAt: "2026-12-01T08:00:00Z" },
      { ...filed("r2", "graduate", ids[1]!), requestedAt: "2026-12-01T09:00:04Z" },
    ];
    const { ny } = setup({ answers: { a: { cards: [picker(ids)], threads } }, requests });
    expect((await ny.read(owner, {})).items.map((i) => i.key)).toEqual(["approval:r1", "card:a:a/t1:pick", "approval:r2"]);
  });

  it("hides a graduate request only while a card offering its item is listed for the caller", async () => {
    let now = 1_000_000;
    const requests = [{ ...filed("r1", "graduate", ids[0]!), requestedAt: "2026-12-01T09:00:05Z" }, filed("r2", "archive", ids[1]!)];
    const { ny, state } = setup({ answers: { a: { cards: [picker(ids)], threads } }, requests, now: () => now });
    const keys = async (caller: Parameters<typeof ny.read>[0] = owner) => {
      now += 10_000;
      const out = await ny.read(caller, {});
      expect(out.counts.total).toBe(out.items.length);
      return out.items.map((i) => i.key);
    };
    expect(await keys()).toEqual(["approval:r2", "card:a:a/t1:pick"]);
    expect(await keys({ all: false, wolf: () => false, domain: () => true })).toEqual(["approval:r2", "approval:r1"]);
    for (const done of [{ heldSkip: true }, { heldAnswer: { picked: { value: [] } } }]) {
      state.answers = { a: { cards: [picker(ids, done)], threads } };
      expect(await keys()).toContain("approval:r1");
    }
    state.answers = { a: { cards: [], threads } };
    expect(await keys()).toEqual(["approval:r2", "approval:r1"]);
    state.answers = { a: { cards: [picker(ids)], threads } };
    await keys();
    state.answers = {};
    state.unavailable = ["a"];
    now += 120_000;
    expect(await keys()).toEqual(["approval:r2", "approval:r1"]);
  });
});
