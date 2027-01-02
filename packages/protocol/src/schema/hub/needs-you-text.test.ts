import { describe, expect, it } from "vitest";
import { needsYouText } from "./needs-you-text.js";
import { NeedsYouQuerySchema, type NeedsYouItem } from "./needs-you.js";

const item = (extra: Partial<NeedsYouItem>): NeedsYouItem => ({ key: "k", kind: "card", raisedAt: "2026-12-01T10:00:00Z", headline: "H", ...extra });
const field = (label: string, kind = "free-text", more: object = {}) => ({ id: "q", kind, label, ...more });
const ask = (fields: object[], extra: object = {}) => ({ tool: "ask", fields, ...extra }) as never;

describe("NeedsYouQuerySchema", () => {
  it("takes held=1 and refuses any other value", () => {
    expect(NeedsYouQuerySchema.safeParse({ held: "1" }).success).toBe(true);
    expect(NeedsYouQuerySchema.safeParse({ held: "0" }).success).toBe(false);
  });
});

describe("needsYouText", () => {
  it.each<[string, Partial<NeedsYouItem>, string]>([
    ["a question", { card: ask([field("Which\n  name?")]) }, "Question: Which name?"],
    [
      "a paged question",
      { card: ask([field("First?"), { ...field("Second?"), id: "r" }], { steps: [{ fields: ["q"] }, { fields: ["r"] }] }) },
      "Question (1 of 2): First?",
    ],
    [
      "a hand-off",
      { card: { tool: "thread_open", fields: [field("Hand off x?", "confirm")], meta: { row: "handoff", title: "Tidy up" } } as never },
      'Confirm: hand off "Tidy up" to its own thread',
    ],
    ["a hand-off without a title", { card: { tool: "thread_open", fields: [field("Hand off x?", "confirm")] } as never }, "Confirm: Hand off x?"],
    [
      "a wolf message",
      { card: { tool: "message_wolf", fields: [field("Send?", "confirm")], meta: { row: "message", to: "rex", text: "private" } } as never },
      "Confirm: send a message to rex",
    ],
    [
      "a sub-agent merge conflict",
      { card: ask([field("Merge conflict merging a into b: f.ts", "single", { options: [{ value: "abandon", label: "Abandon branch" }] })]) },
      "Conflict: sub-agent branch needs a decision",
    ],
    ["a confirmation", { card: { tool: "task_done", fields: [field("Ship it?", "confirm")] } as never }, "Confirm: Ship it?"],
    ["an approval", { kind: "approval", approvalKind: "graduate", title: "Old relay", workId: "work-x-1" }, 'Approve: graduate "Old relay"'],
    ["an approval without a title", { kind: "approval", approvalKind: "archive", workId: "work-x-1" }, "Approve: archive a work item"],
    ["a tool call", { kind: "approval", approvalKind: "tool_call", headline: "Allow send on host?" }, "Approve: send on host?"],
    ["a message approval", { kind: "approval", approvalKind: "message", headline: "Message from luna to rex" }, "Approve: Message from luna to rex"],
    ["a conflict", { kind: "conflict", workId: "work-x-1" }, "Conflict: a work item needs a decision"],
    ["a loop", { kind: "loop", title: "Triage", headline: "Triage: pick a date" }, "Loop: pick a date"],
  ])("says what is waiting for %s", (_name, extra, body) => {
    expect(needsYouText(item(extra)).body).toBe(body);
  });

  it("cuts a long body to 100 characters with an ellipsis", () => {
    const { body } = needsYouText(item({ card: ask([field("x".repeat(200))]) }));
    expect(body).toBe(`Question: ${"x".repeat(89)}\u2026`);
  });

  it("never cuts a surrogate pair in half", () => {
    const { body } = needsYouText(item({ card: ask([field(`${"x".repeat(88)}\u{1F600}${"y".repeat(20)}`)]) }));
    expect(body).toBe(`Question: ${"x".repeat(88)}\u2026`);
  });

  it("titles with the wolf and the thread that answers, leaving out what is missing", () => {
    const title = (extra: Partial<NeedsYouItem>) => needsYouText(item(extra)).title;
    expect(title({ wolf: "luna", threadTitle: "Naming" })).toBe("luna · Naming");
    expect(title({ wolf: "luna", threadTitle: "Child", hostThreadId: "h", hostTitle: "Parent" })).toBe("luna · Parent");
    expect(title({ wolf: "luna" })).toBe("luna");
    expect(title({ kind: "approval" })).toBe("Wolfpack");
  });
});
