/**
 * The handoff tools of the home thread: `thread_open` (hand a groomed feature to its own thread, after the owner's yes) and
 * `threads_list` (the open feature threads with their state). Both are fire-and-forget like `subagent`: thread_open returns
 * once the pointer message was taken; the feature thread's own work is not awaited. Feature threads and children get a refusal.
 */
import type { ThreadSummary } from "@wolfpack/protocol";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { confirmCard, pagedCard } from "@wolfpack/engine/turn/cards.js";
import { Type, defineExtension, defineTool, type Tool, type ToolContext, type ToolResult } from "@wolfpack/engine/extension";
import type { Extension } from "@earendil-works/pi-durable";
import { createMessageTool, type MessageSender } from "../wolf-messages/message-tool.js";

/** What the server offers the tools; set late (the tools are installed before the server exists). */
interface HandoffPreview {
  /** `branch-base:` ref; absent: the thread is cut from the home branch. */
  baseRef?: string;
  /** `autoship: tasks` is set: task_done ships without the owner card. */
  autoship: boolean;
  /** Why a directive could not be read (the hand-off then uses today's defaults). */
  notice?: string;
}

/** The two facts the owner confirms: where the branch is cut from and whether tasks ship on their own. */
const handoffFacts = (p: HandoffPreview): string[] => [
  p.baseRef ? `Branch from origin/${p.baseRef}` : "Branch from the home branch",
  p.autoship ? "Auto-ship tasks: ON (from the feature body)" : "Auto-ship tasks: off (card per task)",
];

export interface ThreadHost {
  /** The thread a conversation belongs to (id and kind), if it is one. */
  threadOf(conversationId: string): { id: string; kind: string } | undefined;
  /** The work item behind an id, or why it cannot be read. `unconfigured`: no Work API, so only the id is known. */
  item(workId: string): Promise<{ ok: true; title: string; kind?: string; domain: string } | { ok: false; message: string }>;
  /** What a hand-off would do, read from the feature's body (or its initiative's) by the same code the real hand-off uses. */
  handoffPreview(workId: string): Promise<HandoffPreview>;
  /** Open or reuse the feature thread and submit the pointer into it (createThread with a brief). */
  open(workId: string, firstPrompt: string, openerThreadId: string): Promise<ThreadSummary & { created: boolean }>;
  /** Every feature thread of this wolf. */
  featureThreads(): (ThreadSummary & { baseRef?: string })[];
  /** Send text into the feature's thread: an idle thread starts a turn, a busy one is steered. Throws when it has no thread or is closed (thread_closed). */
  message(workId: string, text: string): Promise<"started" | "steered" | "queued" | "held">;
  /** From a feature thread's conversation: steer text into its opener's home thread (else the home thread) and note it on the feature. */
  reportHome(fromConversationId: string, text: string): Promise<{ to: string; noted: boolean; fellBack?: boolean }>;
}

export class ThreadBridge {
  host?: ThreadHost;
  /** The sending side of wolf messages (message_wolf). */
  messages?: MessageSender;
  require(): ThreadHost {
    if (!this.host) throw new Error("feature threads are not available on this wolf");
    return this.host;
  }
}

const text = (t: string, extra: Partial<ToolResult> = {}): ToolResult => ({ content: [{ type: "text", text: t }], ...extra });
const refuse = (t: string): ToolResult => text(t, { isError: true });
const firstLine = (m: { message: { content?: unknown } }): string => {
  const c = m.message.content;
  const block = Array.isArray(c) ? (c as { type?: string; text?: string }[]).find((x) => x?.type === "text" && typeof x.text === "string") : undefined;
  return (typeof c === "string" ? c : (block?.text ?? "")).split("\n")[0];
};

/** The first message of a handed-off thread: a pointer, the brief is the plan on the work item. */
const handoffPointer = (workId: string, preview?: HandoffPreview): string =>
  `You've been handed off ${workId} from home. Read the plan with task_query {id: "${workId}"} and start working; keep the tasks, notes, stages and the Record current.` +
  (preview ? ` ${handoffFacts(preview).join(". ")}.` : "");

/** working | waiting on you | idle | done, from the thread's closed flag and status. */
function threadState(s: Pick<ThreadSummary, "closed" | "status">): "working" | "waiting on you" | "idle" | "done" {
  if (s.closed) return "done";
  if (s.status === "needs-you") return "waiting on you";
  if (s.status === "busy") return "working";
  return "idle";
}

export function createThreadTools(bridge: ThreadBridge, config: { domains: string[] }): Tool[] {
  return [
    createMessageTool(bridge),
    defineTool({
      name: "thread_open",
      raisesCard: true,
      description:
        "Hand a groomed feature to its own thread (home thread only). The feature's plan on the work item is the brief: the thread's first message is only a short pointer to it, so groom the plan first. " +
        "Asks the owner to confirm with a card (Hand off / Cancel); nothing opens without their yes. After a yes, call the same tool again with the same workId to open it. " +
        "The thread gets its own worktree and branch, cut from the home branch unless the feature's working document (or its initiative's) has a line `branch-base: <ref>`, then from origin/<ref>; reusing an open one just sends the pointer again. Fire-and-forget: returns when the thread has taken the pointer; do not wait for it or poll.",
      parameters: Type.Object({
        workId: Type.String({ description: "The full feature work id, e.g. work-wolfpack-abc1234. Must be a feature in this wolf's domains." }),
      }),
      execute: async (args, ctx: ToolContext) => {
        const workId = String((args as { workId: string }).workId).trim();
        const host = bridge.require();
        const me = host.threadOf(String(ctx.conversationId));
        if (me?.kind !== "home") return refuse("thread_open works from the home thread only. A feature thread does not hand work off.");
        const info = await host.item(workId);
        if (!info.ok) return refuse(`Cannot hand off ${workId}: ${info.message}`);
        if (info.kind === undefined)
          return refuse(`Cannot hand off ${workId}: its kind is unknown (the Work API is not reachable), so it cannot be checked to be a feature.`);
        if (info.kind !== "feature") return refuse(`Cannot hand off ${workId}: it is a ${info.kind}, only a feature gets its own thread.`);
        if (config.domains.length > 0 && !config.domains.includes(info.domain))
          return refuse(`Cannot hand off ${workId}: domain ${info.domain || "(unknown)"} is not one of this wolf's domains (${config.domains.join(", ")}).`);
        if (!ctx.conversation?.latestCard) return refuse(`Not handed off: nobody can confirm here.`);
        const label = `Hand off ${workId} ${info.title} to its thread?`;
        const preview = await host.handoffPreview(workId);
        const found = await ctx.conversation.latestCard("thread_open", (c) => c.fields.length === 1 && c.fields[0].label === label);
        if (found?.status === "pending")
          return text(`The user was already asked to hand off ${workId}; their answer is pending. Do not ask again: your turn ends here.`, { endTurn: true });
        const yes = found?.status === "answered" && (found.answers?.confirm as { value?: unknown } | undefined)?.value === true;
        const spent = found?.laterResults.some((m) => firstLine(m).startsWith(`Handed off ${workId}`)) ?? false;
        // The cases: an unspent yes: go. Anything else (no card, a spent yes, an explicit Cancel, a superseded/dismissed card): ask a fresh card.
        // A call is the trigger (the owner asked again); the "don't ask again unless they bring it up" rule lives in the reply text, not as a block.
        const ask = () =>
          text(
            `Asked the user to hand off ${workId}. Your turn ends here. If they answer yes, call thread_open again with the same workId; if no, do not ask again unless they bring it up.`,
            {
              card: pagedCard(
                confirmCard({
                  tool: "thread_open",
                  question: label,
                  title: "Hand off",
                  description: `Opens its own thread and worktree and sends it a short pointer to the plan.\n${handoffFacts(preview)
                    .map((f) => `- ${f}`)
                    .join("\n")}${preview.notice ? `\n- ${preview.notice}` : ""}`,
                  confirmLabel: "Hand off",
                  rejectLabel: "Cancel",
                }),
              ),
            },
          );
        if (!yes || spent) return ask();
        try {
          const r = await host.open(workId, handoffPointer(workId, preview), me.id);
          return text(
            `Handed off ${workId}: thread ${r.id}, branch ${r.workspace?.branch ?? "(none)"}, ${r.created ? "created" : "reused"}, pointer ${r.handoff?.accepted ? "accepted" : "not accepted"}. It works on its own; do not poll.${r.handoff?.notice ? `\n${r.handoff.notice}` : ""}`,
          );
        } catch (e) {
          // The yes stays unspent (no "Handed off" result), so the same call can be retried.
          return refuse(`Not handed off: ${e instanceof Error ? e.message : String(e)}. The owner's yes still stands; call thread_open again to retry.`);
        }
      },
    }),
    defineTool({
      name: "thread_message",
      description:
        "Send a short message to a feature thread you handed off (home thread only), e.g. an owner decision or a correction. No card, no confirmation. An idle thread starts a turn; a busy one has it steered into its running turn without interrupting. " +
        "A closed (graduated) thread refuses it. Plans and decisions still belong in notes on the work item; this only wakes the thread.",
      parameters: Type.Object({
        workId: Type.String({ description: "The full feature work id of an open feature thread." }),
        text: Type.String({ description: "The message, a few sentences." }),
      }),
      execute: async (args, ctx: ToolContext) => {
        const { workId, text: msg } = args as { workId: string; text: string };
        const host = bridge.require();
        const me = host.threadOf(String(ctx.conversationId));
        if (me?.kind !== "home") return refuse("thread_message works from the home thread only.");
        if (!msg.trim()) return refuse("thread_message needs a non-empty text.");
        try {
          const how = await host.message(workId.trim(), msg);
          return text(`Message to ${workId.trim()}: ${how}. Do not wait for it or poll.`);
        } catch (e) {
          return refuse(`Not sent: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    }),
    defineTool({
      name: "report_home",
      description:
        "Report a milestone to home (feature threads only): a task shipped, the feature is ready for review, you are blocked. The report is steered into the home thread that handed you off, prefixed with your work id, and also written as a note on the feature. " +
        "Keep it to a few lines. Notes alone never wake home; this does.",
      parameters: Type.Object({ text: Type.String({ description: "The report, a few lines." }) }),
      execute: async (args, ctx: ToolContext) => {
        const msg = String((args as { text: string }).text);
        const host = bridge.require();
        const me = host.threadOf(String(ctx.conversationId));
        if (me?.kind !== "feature") return refuse("report_home works from a feature thread only.");
        if (!msg.trim()) return refuse("report_home needs a non-empty text.");
        try {
          const r = await host.reportHome(String(ctx.conversationId), msg);
          return text(
            `Reported to ${r.to}${r.fellBack ? " (the opener thread is gone or closed; delivered to home)" : ""}${r.noted ? " and noted on the feature" : " (the note on the feature could not be saved)"}.`,
          );
        } catch (e) {
          return refuse(`Not reported: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
    }),
    defineTool({
      name: "threads_list",
      description:
        "List this wolf's feature threads: work id and title, state (working, waiting on you, idle, done), branch and who opened it. Marks the ones this home handed off.",
      parameters: Type.Object({}),
      execute: async (_args, ctx: ToolContext) => {
        const host = bridge.require();
        const me = host.threadOf(String(ctx.conversationId));
        if (me?.kind !== "home") return refuse("threads_list works from the home thread only.");
        const rows = host.featureThreads().map((s) => {
          const opener = s.openerThreadId ? (s.openerThreadId === me.id ? "handed off by this home" : `opened from ${s.openerThreadId}`) : "no opener";
          return `- ${s.boundWorkItem ?? s.id} ${s.title} [${threadState(s)}] branch ${s.workspace?.branch ?? "(none)"}${s.baseRef ? ` base ${s.baseRef}` : ""}${s.settings && s.settings.autonomy !== "ask" ? " autoship tasks" : ""}, ${opener}`;
        });
        return text(rows.length ? rows.join("\n") : "No feature threads.");
      },
    }),
  ];
}

export function createThreadToolsExtension(
  bridge: ThreadBridge,
  config: { wolfDen: string; wolfName: string; domains: string[]; onCardTool?: (name: string) => void },
): Extension {
  return adaptToDurable(defineExtension({ name: "wolfd-threads", tools: createThreadTools(bridge, config) }), config);
}
