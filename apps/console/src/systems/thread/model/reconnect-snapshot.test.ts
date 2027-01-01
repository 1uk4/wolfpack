// Seam: `ThreadSession` (applyDetail, loadEarlier, applyEvent, resumeSince) against the protocol's real `pageRange`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pageRange, type ThreadMessage } from "@wolfpack/protocol";
import { listPins, syncObjectPins } from "./pin-store.ts";
import { objectBlocks } from "./pins.ts";
import { ThreadSession } from "./session.ts";

const at = "2026-12-03T09:00:00.000Z";
const msg = (id: string, role: "user" | "assistant" = "assistant", extra: Record<string, unknown> = {}) =>
  ({ id, role, text: id, at, ...extra }) as ThreadMessage;
const all = (n: number) => Array.from({ length: n }, (_, i) => msg(`m${i}`, i % 2 ? "assistant" : "user"));
const detail = (messages: ThreadMessage[], extra: Record<string, unknown> = {}) =>
  ({ id: "howler/f1", wolf: "howler", kind: "feature", title: "F", messages, busy: false, lastEventId: 4, ...extra }) as never;
const ev = (id: number, rest: Record<string, unknown>) => ({ id, threadId: "howler/f1", at, actor: { kind: "wolf" }, ...rest }) as never;

function thread(loaded: ThreadMessage[] = []) {
  const server = { messages: loaded };
  const api = {
    getThread: async (_id: string, o: { limit?: number; before?: string } = {}) => {
      const p = pageRange(server.messages, o);
      return detail(server.messages.slice(p.start, p.end), { hasMore: p.hasMore });
    },
  } as never;
  return { server, s: new ThreadSession({ api, id: "howler/f1" }) };
}

async function opened(messages: ThreadMessage[], pages = 1) {
  const t = thread(messages);
  t.s.applyDetail(detail(messages.slice(-25), { hasMore: messages.length > 25 }));
  for (let i = 0; i < pages; i++) await t.s.loadEarlier();
  return t;
}

function reconnect(t: ReturnType<typeof thread>, extra: Record<string, unknown> = {}, inFlight?: Record<string, unknown>, trimmedTo?: number) {
  const { messages } = t.server;
  const page = pageRange(messages, { since: t.s.resumeSince() });
  const start = trimmedTo ?? page.start;
  const paged = page.cursor || trimmedTo !== undefined ? { hasMore: start > 0 } : {};
  t.s.applyEvent(ev(99, { type: "snapshot", upToId: 99, thread: detail(messages.slice(start), { ...paged, ...extra }), ...(inFlight ? { inFlight } : {}) }));
}

const ids = (s: ThreadSession) => s.getSnapshot().messages.map((m) => m.id);
const idsOf = (messages: ThreadMessage[]) => messages.map((m) => m.id);
const part = (s: ThreadSession, id: string, type: string) =>
  s
    .getSnapshot()
    .messages.find((m) => m.id === id)
    ?.parts.find((p) => p.type === type);

async function droppedAfterSteer() {
  const before = all(100);
  const t = await opened(before);
  const steer = msg("steer", "user");
  t.s.applyEvent(ev(5, { type: "turn-start", turnId: "turn-1" }));
  t.s.applyEvent(ev(6, { type: "text-delta", turnId: "turn-1", text: "A1" }));
  t.s.applyEvent(ev(7, { type: "message", message: steer }));
  t.server.messages = [...before, msg("A1"), steer, ...Array.from({ length: 30 }, (_, i) => msg(`n${i}`))];
  return t;
}

describe("ThreadSession reconnect snapshot from `resumeSince`", () => {
  it("keeps every loaded message once and adds all that arrived, however many", async () => {
    for (const away of [0, 10, 30, 200]) {
      const t = await opened(all(300));
      t.server.messages = all(300 + away);
      reconnect(t);
      assert.deepEqual(ids(t.s), idsOf(t.server.messages.slice(225)), `away ${away}`);
      assert.equal(t.s.getSnapshot().hasMore, true);
    }
  });

  it("keeps the reply before a steer that was appended during the turn", async () => {
    const t = await droppedAfterSteer();
    reconnect(t);
    assert.deepEqual(ids(t.s), idsOf(t.server.messages.slice(25)));
  });

  it("asks for a full snapshot while it holds nothing read from the record before an appended or live row", () => {
    const appended = thread();
    appended.s.applyDetail(detail([]));
    appended.s.applyEvent(ev(5, { type: "turn-start", turnId: "turn-1" }));
    appended.s.applyEvent(ev(6, { type: "message", message: msg("steer", "user") }));
    assert.equal(appended.s.resumeSince(), undefined);
    const live = thread();
    live.s.applyDetail(detail([]));
    live.s.applyEvent(ev(5, { type: "turn-start", turnId: "turn-1" }));
    live.s.applyEvent(ev(6, { type: "text-delta", turnId: "turn-1", text: "hi" }));
    live.s.applyEvent(ev(7, { type: "turn-end", turnId: "turn-1", stopReason: "stop" }));
    assert.equal(live.s.resumeSince(), undefined);
  });

  it("shows a decision revised on an old loaded message, and a pin changed on one", async () => {
    const object = (rev: number, extra: Record<string, unknown>) => ({ objects: [{ objectId: "d1", type: "decision", rev, data: { v: rev }, ...extra }] });
    for (const [rev, extra] of [
      [2, {}],
      [1, { pinned: false, pinRev: 1 }],
    ] as const) {
      const before = all(100).map((m, i) => (i === 31 ? { ...m, ...object(1, {}) } : m));
      const t = await opened(before);
      t.server.messages = before.map((m, i) => (i === 31 ? { ...m, ...object(rev, extra) } : m));
      reconnect(t);
      const shown = part(t.s, "m31", "object")!;
      assert.deepEqual({ rev: shown.rev, pinned: shown.pinned }, { rev, pinned: (extra as { pinned?: boolean }).pinned });
    }
  });

  it("shows an old loaded message's card as answered once that happened elsewhere", async () => {
    const ask = { callId: "c1", name: "ask", args: {}, card: { tool: "ask", fields: [] } };
    const before = all(100).map((m, i) => (i === 31 ? { ...m, tools: [ask] } : m));
    const t = await opened(before);
    t.server.messages = before.map((m, i) => (i === 31 ? { ...m, tools: [{ ...ask, answer: {} }] } : m));
    reconnect(t);
    assert.ok("c1" in t.s.getSnapshot().settled);
  });

  it("shows and can open the chip of an old decision after a first open, and of one revised while away", () => {
    const decision = { objectId: "d1", type: "decision", rev: 1, seq: 1, data: { options: [{ id: "a", label: "A" }], chosen: "a", rationale: "r" } };
    const messages = all(600).map((m, i) => (i === 31 ? { ...m, objects: [decision] } : m)) as ThreadMessage[];
    const chip = (s: ThreadSession, thread: string) => {
      const blocks = objectBlocks(s.getSnapshot().messages.map((m) => ({ ...m, parts: m.parts })));
      syncObjectPins(
        thread,
        blocks.map((o) => ({ type: o.type, id: o.objectId, rev: o.rev })),
      );
      return listPins(thread).map((p) => [p.id, blocks.some((o) => o.objectId === p.id)]);
    };

    const fresh = thread(messages);
    const first = pageRange(messages, { limit: 200, strip: true });
    fresh.s.applyDetail(detail(messages.slice(first.start), { hasMore: first.hasMore }));
    assert.deepEqual(chip(fresh.s, "first-open"), [["d1", true]]);

    const held = thread(messages);
    held.s.applyDetail(detail(messages.slice(-25), { hasMore: true }));
    const revised = { callId: "r", name: "show_decision", args: { objectId: "d1" }, result: "ok" };
    held.server.messages = [
      ...messages.map((m, i) => (i === 31 ? { ...m, objects: [{ ...decision, rev: 2, seq: 2 }] } : m)),
      msg("rev", "assistant", { tools: [revised] }),
    ];
    const page = pageRange(held.server.messages, { since: held.s.resumeSince(), strip: true });
    held.s.applyEvent(ev(99, { type: "snapshot", upToId: 99, thread: detail(held.server.messages.slice(page.start), { hasMore: page.hasMore }) }));
    assert.deepEqual(ids(held.s), idsOf(held.server.messages.slice(31)));
    assert.deepEqual(chip(held.s, "revised"), [["d1", true]]);
  });
});
