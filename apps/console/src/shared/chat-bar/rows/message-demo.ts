/** Dev-only screenshot aid: localStorage "wolfpack.dev.messageDemo" = 1..2 adds sample wolf message rows; they never reach the hub. Inert in production builds. */
import type { PendingCard } from "@wolfpack/protocol";
import type { ApprovalRow } from "../../sdk";

const sample = (id: string, to: string, text: string): PendingCard =>
  ({
    callId: `wolf-message-${id}`,
    card: { tool: "message_wolf", fields: [], meta: { row: "message", messageId: id, from: "alpha", to, text } },
  }) as unknown as PendingCard;

const SAMPLES = [
  sample("msg-demo-1", "beta", "The build is green.\nPlease rebase before you open your pull request."),
  sample("msg-demo-2", "gamma", `A 4000 character message, this one always fails to send.\n\n${"long text ".repeat(400)}`.slice(0, 4000)),
];

export function messageDemoCards(): PendingCard[] {
  if (process.env.NODE_ENV === "production") return [];
  try {
    const n = Number(globalThis.localStorage?.getItem("wolfpack.dev.messageDemo"));
    return n === 1 || n === 2 ? SAMPLES.slice(0, n) : [];
  } catch {
    return [];
  }
}

/** The same samples as approval requests, for the Approvals page. Deciding one is refused by the hub: it knows no such request. */
export const messageDemoRequests = (): ApprovalRow[] =>
  messageDemoCards().map((c) => {
    const meta = c.card.meta as { messageId: string; from: string; to: string; text: string };
    return {
      ...meta,
      id: `apr-${meta.messageId}`,
      kind: "message",
      requestedBy: { wolf: meta.from },
      requestedAt: new Date().toISOString(),
      preview: null,
      target: null,
      status: "pending",
    };
  });

export const isDemoMessage = (id: string): boolean => id.startsWith("msg-demo-");

/** The first sample succeeds, the second fails, both after a second. */
export const demoDecision = (id: string, status: "sent" | "declined"): Promise<{ message: { status: string } }> =>
  new Promise((resolve, reject) =>
    setTimeout(() => (id === "msg-demo-1" ? resolve({ message: { status } }) : reject(new Error("Demo: the hub could not be reached."))), 1000),
  );
