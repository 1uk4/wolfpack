/** Dev-only preview: localStorage "wolfpack.dev.needsYouDemo" = "1" adds one made-up row of every kind to the Needs you page; none reaches the hub. Inert in production builds. */
import type { NeedsYouItem } from "@wolfpack/protocol";
import type { ApprovalRow } from "../sdk";

const loaded = Date.now();
const raisedAt = (minutes: number) => new Date(loaded - minutes * 60_000).toISOString();
const row = (name: string, kind: NeedsYouItem["kind"], minutes: number, headline: string, over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({
  key: `demo:${name}`,
  kind,
  raisedAt: raisedAt(minutes),
  headline,
  ...over,
});
const request = (name: string, approvalKind: string, minutes: number, title: string): NeedsYouItem =>
  row(name, approvalKind === "conflict" ? "conflict" : "approval", minutes, title, {
    requestId: `demo-${name}`,
    approvalKind,
    title,
    workId: "work-demo-abc1234",
    wolf: "alpha",
  });

const card = (name: string, minutes: number, headline: string, body: NonNullable<NeedsYouItem["card"]>): NeedsYouItem =>
  row(name, "card", minutes, headline, { wolf: "alpha", threadId: "alpha/demo", callId: `demo-${name}`, card: body });
const confirm = { id: "confirm", kind: "confirm" as const, label: "Confirm?" };

export const DEMO_OFFLINE = "demo-offline";
export const isDemoItem = (i: NeedsYouItem): boolean => i.key.startsWith("demo:");

export function needsYouDemo(): { items: NeedsYouItem[]; requests: ApprovalRow[] } {
  const none = { items: [], requests: [] };
  if (process.env.NODE_ENV === "production") return none;
  try {
    if (globalThis.localStorage?.getItem("wolfpack.dev.needsYouDemo") !== "1") return none;
  } catch {
    return none;
  }
  return {
    items: [
      row("card", "card", 300, "Which colour should the button be?", { wolf: "alpha", threadId: "alpha/demo" }),
      request("graduate", "graduate", 240, "Made-up feature to graduate"),
      { ...card("offline", 235, "Ship from a laptop that is off?", { tool: "task_done", fields: [confirm] }), wolf: DEMO_OFFLINE },
      card("handoff", 230, "Hand off", {
        tool: "thread_open",
        fields: [confirm],
        meta: { row: "handoff", title: "Made-up feature", text: "Opens its own thread and worktree." },
      }),
      card("wolf-message", 220, "Message from alpha to gamma", {
        tool: "message_wolf",
        fields: [confirm],
        meta: { row: "message", messageId: "msg-demo-page", from: "alpha", to: "gamma", text: "The release is out.\nNothing else to do." },
      }),
      card("graduation", 210, "Graduate 3 items?", {
        tool: "task_graduate",
        meta: { wolf: "alpha" },
        fields: [
          {
            id: "picked",
            kind: "multi",
            label: "Pick the ones to graduate",
            options: ["First", "Second", "Third"].map((n) => ({ value: `work-demo-${n.toLowerCase()}`, label: `${n} made-up item` })),
          },
        ],
      }),
      request("archive", "archive", 180, "Made-up task to archive"),
      row("message", "approval", 120, "Message from alpha to beta", { requestId: "demo-message", approvalKind: "message" }),
      row("tool", "approval", 90, "Allow send_message?", { requestId: "ask-demo-short", approvalKind: "tool_call" }),
      request("conflict", "conflict", 60, "Made-up item with a conflict"),
      row("loop", "loop", 30, "Made-up loop: the run needs a look", { workId: "work-demo-abc1234" }),
    ],
    requests: [
      {
        id: "demo-message",
        kind: "message",
        messageId: "msg-demo-1",
        from: "alpha",
        to: "beta",
        text: "The build is green.\nPlease rebase before you open your pull request.",
        requestedBy: { wolf: "alpha" },
        requestedAt: raisedAt(120),
        preview: null,
        target: null,
        status: "pending",
      },
    ],
  };
}
