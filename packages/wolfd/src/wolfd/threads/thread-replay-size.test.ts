/** No thread stream event may pass the hub's 1 MiB block limit, and a trimmed snapshot stays usable. */
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { ThreadEventSchema, type ThreadDetail, type ThreadEvent } from "@wolfpack/protocol";
import { ThreadReplay } from "./thread-replay.js";

const MIB = 1024 * 1024;
const AT = "2026-01-01T00:00:00.000Z";
const base = { id: 1, threadId: "t", at: AT, actor: { id: "wolfd", kind: "system" as const } };
const LONG_ID = `call-${"i".repeat(2000)}`;
const many = () => Array.from({ length: 100_000 }, (_, i) => ({ n: i }));
const manyKeys = () => Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`k${i}`, 1]));

const detail = (over: Partial<ThreadDetail> = {}): ThreadDetail =>
  ({
    id: "t",
    wolf: "alpha",
    kind: "home",
    status: "idle",
    title: "t",
    updatedAt: AT,
    messages: [],
    busy: false,
    lastEventId: 0,
    ...over,
  }) as ThreadDetail;
const msg = (id: string, role: "user" | "assistant", text: string, tools?: unknown[]) =>
  ({ id, role, text, at: AT, ...(tools ? { tools } : {}) }) as ThreadDetail["messages"][number];
const askCard = (callId: string, meta?: Record<string, unknown>) => ({
  callId,
  threadId: "t",
  raisedAt: AT,
  card: { tool: "ask", fields: [{ kind: "free-text" as const, id: "q", label: "Which one?" }], ...(meta ? { meta } : {}) },
});

/** Serve a stream and hand back what was written: the opening snapshot, then whatever is broadcast. */
function open(thread: ThreadDetail, running = true) {
  const written: string[] = [];
  const replay = new ThreadReplay({ threadId: "t", running: () => (running ? { turnId: "u" } : null), detail: () => thread });
  const req = Object.assign(new EventEmitter(), { headers: { "last-event-id": "other:1" } }) as unknown as IncomingMessage;
  const res = Object.assign(new EventEmitter(), {
    writeHead: () => {},
    flushHeaders: () => {},
    write: (s: string) => written.push(s),
    end: () => {},
  }) as unknown as ServerResponse;
  replay.serve(req, res, new URL("http://x/stream"), "ab");
  res.emit("close"); // stops the keepalive; broadcast below goes straight to a fresh subscriber
  const frames = () =>
    written
      .filter((w) => w.startsWith("id: "))
      .map((w) => {
        expect(Buffer.byteLength(w)).toBeLessThan(MIB);
        return ThreadEventSchema.parse(JSON.parse(w.slice(w.indexOf("data: ") + 6))) as any;
      });
  return { replay, req, res, written, frames };
}
/** The one frame a live subscriber gets for `ev`. */
function sent(ev: unknown): any {
  const s = open(detail());
  s.replay.serve(s.req, s.res, new URL("http://x/stream"), "ab");
  s.written.length = 0;
  s.replay.broadcast(ev as ThreadEvent);
  s.res.emit("close");
  return s.frames()[0];
}
const snapshotOf = (over: Partial<ThreadDetail>) => open(detail(over)).frames()[0];

describe("thread stream event size", () => {
  it("a trimmed snapshot with a turn in flight keeps the turn's prompt as settled history, with a cursor before it", () => {
    const t = snapshotOf({
      busy: true,
      messages: [
        msg("m1", "user", "old ".repeat(100_000)),
        msg("m2", "assistant", "done"),
        msg("m3", "user", "please do it"),
        msg("m4", "assistant", "z".repeat(1_000_000), [{ callId: LONG_ID, name: "bash", args: {}, result: "r" }]),
      ],
    }).thread;
    expect(t.messages.map((m: any) => m.id).slice(-2)).toEqual(["m3", "m4"]);
    expect(t.messages.at(-2).text).toBe("please do it");
    expect(t.hasMore).toBe(true);
    expect(t.cursor).toBe(t.messages[0].id);
    expect(t.cursor).not.toBe("m4");
    expect(t.messages.at(-1).tools[0].callId).toBe(LONG_ID);
  });

  it("an 800 KB message keeps far more than a fraction of it", () => {
    const m = sent({ ...base, type: "message", message: msg("m1", "user", "y".repeat(800_000)) }).message;
    expect(m.text.length).toBeGreaterThan(700_000);
  });

  it("a shortened tool update keeps the end of the output", () => {
    const ev = sent({ ...base, type: "tool-update", turnId: "u", callId: LONG_ID, output: `start${"o".repeat(1_200_000)}the end` });
    expect(ev.output.endsWith("the end")).toBe(true);
    expect(ev.callId).toBe(LONG_ID);
  });

  it.each([
    ["tool-start args array", { ...base, type: "tool-start", turnId: "u", callId: "c", name: "x", args: many() }],
    ["tool-start many-key args", { ...base, type: "tool-start", turnId: "u", callId: "c", name: "x", args: manyKeys() }],
    ["object-upsert data", { ...base, type: "object-upsert", turnId: "u", objectId: "o", objectType: "table", rev: 1, data: many() }],
    ["message args", { ...base, type: "message", message: msg("m", "assistant", "a", [{ callId: "c", name: "x", args: many() }]) }],
    ["card-pending meta", { ...base, type: "card-pending", card: askCard("c", { rows: many() }) }],
  ])("100k small values still fit: %s", (_name, ev) => {
    expect(sent(ev)?.type).toBe(ev.type);
  });

  it("a snapshot full of many-key args and objects fits", () => {
    const tools = Array.from({ length: 5 }, (_, i) => ({ callId: `c${i}`, name: "x", args: manyKeys() }));
    const objects = Array.from({ length: 5000 }, (_, i) => ({ objectId: `o${i}`, type: "table", rev: 1, data: { v: "d".repeat(200) }, seq: i }));
    const m = { ...msg("m2", "assistant", "a", tools), objects } as ThreadDetail["messages"][number];
    const t = snapshotOf({ messages: [msg("m1", "user", "go"), m], busy: true }).thread;
    expect(t.messages.map((x: any) => x.id)).toEqual(["m1", "m2"]);
  });

  it("pending cards survive: all when their extras are bulky, the oldest when there are too many to carry", () => {
    const bulky = snapshotOf({ pendingCards: [askCard("c1", { rows: many() }), askCard("c2")] as never }).thread;
    expect(bulky.pendingCards.map((c: any) => c.callId)).toEqual(["c1", "c2"]);
    expect(bulky.pendingCards[0].card.fields[0].label).toBe("Which one?");
    const crowd = Array.from({ length: 20_000 }, (_, i) => askCard(`c${i}`));
    const t = snapshotOf({ pendingCards: crowd as never }).thread;
    expect(t.pendingCards[0].callId).toBe("c0");
    expect(t.pendingCards.length).toBeGreaterThan(100);
  });

  describe("a card waiting for the owner", () => {
    const value = `option-${"v".repeat(3000)}`;
    const fields = [
      {
        kind: "single" as const,
        id: "q",
        label: "Approve the plan?",
        description: "plan ".repeat(2000),
        options: [
          { value, label: "Yes" },
          { value: "no", label: "No" },
        ],
      },
    ];
    const saved = { q: { value } };
    const card = { tool: "ask", fields };
    const pending = { callId: "p", threadId: "t", raisedAt: AT, card, heldAnswer: saved, pageAnswers: saved, draft: saved };
    const calls = () => Array.from({ length: 200 }, (_, i) => ({ callId: `c${i}`, name: "bash", args: {}, result: "r".repeat(4096) }));
    const turn = () => msg("m2", "assistant", "a", [...calls(), { callId: "p", name: "ask", args: {}, card, answer: saved, pageAnswers: saved }]);

    it("arrives whole beside bulky tool calls, in a snapshot and in a live event", () => {
      const t = snapshotOf({ busy: true, messages: [msg("m1", "user", "go"), turn()], pendingCards: [pending] as never }).thread;
      expect(t.pendingCards).toEqual([pending]);
      expect(t.messages.at(-1).tools.at(-1)).toMatchObject({ card, answer: saved, pageAnswers: saved });
      expect(sent({ ...base, type: "message", message: turn() }).message.tools.at(-1)).toMatchObject({ card, answer: saved, pageAnswers: saved });
    });

    it("is left out, never shortened, when it cannot fit", () => {
      const huge = { ...pending, callId: "huge", card: { tool: "ask", fields: [{ ...fields[0]!, description: "x".repeat(900_000) }] } };
      const t = snapshotOf({ pendingCards: [huge, pending] as never }).thread;
      expect(t.pendingCards).toEqual([pending]);
      expect(sent({ ...base, type: "card-pending", card: huge })).toBeUndefined();
    });
  });

  it("trims a very long transcript", () => {
    const messages = Array.from({ length: 200_000 }, (_, i) => msg(`m${i}`, "user", "hi"));
    expect(snapshotOf({ messages }).thread.messages.at(-1).id).toBe("m199999");
  });
});
