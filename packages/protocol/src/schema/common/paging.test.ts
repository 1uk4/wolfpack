import { describe, expect, it } from "vitest";
import { pageRange } from "./paging.js";
import type { ThreadMessage } from "../index.js";

const msgs = (n: number, tools: Record<number, string> = {}): ThreadMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? "assistant" : "user",
    text: `t${i}`,
    at: "2026-10-29T00:00:00Z",
    ...(tools[i] ? { tools: [{ callId: tools[i]!, name: "ask", args: {} }] } : {}),
  }));

describe("pageRange", () => {
  it("no limit = everything, no paging fields", () => {
    expect(pageRange(msgs(120), {})).toEqual({ start: 0, end: 120, hasMore: false });
  });
  it("newest page is the last `limit`; cursor is its first id", () => {
    expect(pageRange(msgs(120), { limit: 50 })).toEqual({ start: 70, end: 120, hasMore: true, cursor: "m70" });
  });
  it("widens to hold a pending card's message", () => {
    expect(pageRange(msgs(120, { 10: "c1" }), { limit: 50, requiredCallIds: ["c1"] })).toMatchObject({ start: 10 });
  });
  it("before: exactly the limit older messages; unknown cursor is empty", () => {
    expect(pageRange(msgs(120), { limit: 50, before: "m70" })).toEqual({ start: 20, end: 70, hasMore: true, cursor: "m20" });
    expect(pageRange(msgs(120), { limit: 50, before: "m30" })).toEqual({ start: 0, end: 30, hasMore: false, cursor: "m0" });
    expect(pageRange(msgs(120), { limit: 50, before: "nope" })).toEqual({ start: 0, end: 0, hasMore: false });
  });
  it("since: from that message to the end, at least 25 and any pending card; an unknown one pages nothing", () => {
    for (const away of [0, 10]) expect(pageRange(msgs(300), { since: `m${299 - away}` })).toEqual({ start: 275, end: 300, hasMore: true, cursor: "m275" });
    expect(pageRange(msgs(300), { since: "m269" })).toMatchObject({ start: 269 });
    expect(pageRange(msgs(900), { since: "m99" })).toMatchObject({ start: 99, end: 900 });
    expect(pageRange(msgs(300, { 10: "c1" }), { since: "m299", requiredCallIds: ["c1"] })).toMatchObject({ start: 10 });
    expect(pageRange(msgs(300), { since: "nope" })).toEqual({ start: 0, end: 300, hasMore: false });
  });
  it("strip: the newest page also holds what the pinned strip shows, and nothing for objects it does not", () => {
    const thread = (objects: Record<number, Record<string, unknown>>, tools: Record<number, Record<string, unknown>> = {}) =>
      msgs(600).map((m, i) => ({
        ...m,
        ...(objects[i] ? { objects: [{ rev: 1, seq: i + 1, data: {}, ...objects[i] }] } : {}),
        ...(tools[i] ? { tools: [tools[i]] } : {}),
      })) as ThreadMessage[];
    const start = (messages: ThreadMessage[]) => pageRange(messages, { limit: 200, strip: true }).start;
    const d = (objectId: string, extra = {}) => ({ objectId, type: "decision", ...extra });
    const frame = (objectId: string, extra = {}) => ({ objectId, type: "view", data: { kind: "frame" }, ...extra });
    expect(start(thread({}))).toBe(400);
    expect(start(thread({ 10: d("a"), 20: { objectId: "c", type: "checklist" } }))).toBe(10);
    expect(start(thread({ 10: d("a", { pinned: false }) }))).toBe(400);
    expect(start(thread({ 10: d("a"), 500: d("b") }))).toBe(400);
    expect(start(thread({ 10: d("a", { seq: 900 }), 500: d("b") }))).toBe(10);
    expect(start(thread({ 10: frame("f"), 500: frame("g") }))).toBe(400);
    expect(start(thread({ 10: frame("f", { pinned: true }), 500: frame("g") }))).toBe(10);
    expect(start(thread({ 10: { objectId: "w", type: "view", data: { kind: "work" } } }))).toBe(400);
    const hide = { callId: "p", name: "pin", args: { objectId: "task", pinned: false }, result: "ok" };
    expect(start(thread({}, { 11: hide }))).toBe(11);
    expect(start(thread({}, { 11: { ...hide, isError: true } }))).toBe(400);
    expect(pageRange(thread({ 10: d("a") }), { limit: 200 }).start).toBe(400);
  });
  it("strip with `since`: reaches back only for a strip object that a held or later message changed", () => {
    const old = { objectId: "a", type: "decision", rev: 2, seq: 2, data: {} };
    const revise = { callId: "r", name: "show_decision", args: { objectId: "a" }, result: "ok" };
    const messages = (tools: unknown[]) =>
      msgs(600).map((m, i) => ({ ...m, ...(i === 10 ? { objects: [old] } : {}), ...(i === 590 ? { tools } : {}) })) as ThreadMessage[];
    expect(pageRange(messages([]), { since: "m500", strip: true }).start).toBe(500);
    expect(pageRange(messages([revise]), { since: "m500", strip: true }).start).toBe(10);
    const unpinned = messages([{ callId: "u", name: "pin", args: { objectId: "b", pinned: false }, result: "ok" }]);
    unpinned[550] = { ...unpinned[550]!, objects: [{ objectId: "b", type: "decision", rev: 1, seq: 3, data: {}, pinned: false }] };
    expect(pageRange(unpinned, { since: "m500", strip: true }).start).toBe(10);
    const gone = messages([{ callId: "u", name: "pin", args: { objectId: "a", pinned: false }, result: "ok" }]);
    gone[10] = { ...gone[10]!, objects: [{ ...old, type: "decision", pinned: false }] };
    expect(pageRange(gone, { since: "m500", strip: true }).start).toBe(10);
  });
});
