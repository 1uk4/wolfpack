/**
 * The handoff tools of the home thread: `thread_open` (hand a groomed feature to its own thread, after the owner's yes) and
 * `threads_list` (the open feature threads with their state). Both are fire-and-forget like `subagent`: thread_open returns
 * once the pointer message was taken; the feature thread's own work is not awaited. Feature threads and children get a refusal.
 */
import type { ThreadSummary } from "@wolfpack/protocol";
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import { Type, defineExtension, defineTool, type Tool, type ToolContext, type ToolResult } from "@wolfpack/engine/extension";
import type { Extension } from "@earendil-works/pi-durable";
import { handedOffText, handoffPointer, type HandoffItem, type HandoffPreview, type HandoffRows, type HandoffState } from "../cards/handoff-rows.js";
import { createMessageTool, type MessageSender } from "../wolf-messages/message-tool.js";

export interface ThreadHost {
  /** The thread a conversation belongs to (id and kind), if it is one. */
  threadOf(conversationId: string): { id: string; kind: string } | undefined;
  /** The work item behind an id, or why it cannot be read. `unconfigured`: no Work API, so only the id is known. */
  item(workId: string): Promise<HandoffItem>;
  /** What the feature's thread shows now, for an open that did not finish: \`pointer\` is the first message it should have. */
  handoffState(workId: string, pointer: string): HandoffState;
  /** The attached feature thread and its branch; rejects when the branch cannot be read. */
  handoffThread(workId: string): Promise<{ id: string; branch?: string } | undefined>;
  /** What a hand-off would do, read from the feature's body (or its initiative's) by the same code the real hand-off uses. */
  handoffPreview(workId: string): Promise<HandoffPreview>;
  /** Open or reuse the feature thread and submit the pointer into it (createThread with a brief). */
  open(workId: string, firstPrompt: string, openerThreadId: string, approved?: HandoffPreview): Promise<ThreadSummary & { created: boolean }>;
  /** Is a hand-off card for this feature still open on the home thread (a row, or an older paged card)? */
  handoffCardOpen(workId: string): boolean;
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
  /** The hand-off rows thread_open raises. */
  handoffs?: HandoffRows;
  /** Why a work item cannot be handed off (the wolf's domains are the tools' to know). Set by createThreadTools. */
  refusal?: (workId: string, item: Extract<HandoffItem, { ok: true }>) => string | undefined;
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

/** working | waiting on you | idle | done, from the thread's closed flag and status. */
function threadState(s: Pick<ThreadSummary, "closed" | "status">): "working" | "waiting on you" | "idle" | "done" {
  if (s.closed) return "done";
  if (s.status === "needs-you") return "waiting on you";
  if (s.status === "busy") return "working";
  return "idle";
}

export function createThreadTools(bridge: ThreadBridge, config: { domains: string[] }): Tool[] {
  const refusal = (_workId: string, item: Extract<HandoffItem, { ok: true }>): string | undefined => {
    if (item.kind !== "feature") return `it is a ${item.kind}, only a feature gets its own thread.`;
    if (config.domains.length > 0 && !config.domains.includes(item.domain))
      return `domain ${item.domain || "(unknown)"} is not one of this wolf's domains (${config.domains.join(", ")}).`;
    return item.finished ? "it is finished (shipped, cancelled, archived or graduated)." : undefined;
  };
  bridge.refusal = refusal;
  return [
    createMessageTool(bridge),
    defineTool({
      name: "thread_open",
      description:
        "Hand a groomed feature to its own thread (home thread only). The feature's plan on the work item is the brief: the thread's first message is only a short pointer to it, so groom the plan first. " +
        "Asks the owner to confirm with a row (Hand off / Cancel) and returns; nothing opens without their yes. After a yes the thread is opened for you and you get a message saying so: do not call this again. " +
        "The thread gets its own worktree and branch, cut from the home branch unless the feature's working document (or its initiative's) has a line `branch-base: <ref>`, then from origin/<ref>; reusing an open one just sends the pointer again. Fire-and-forget: returns once the row is raised; the thread is opened after the yes and works on its own, so do not wait for it or poll.",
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
        const refused = refusal(workId, info);
        if (refused) return refuse(`Cannot hand off ${workId}: ${refused}`);
        if (!ctx.conversation?.latestCard) return refuse(`Not handed off: nobody can confirm here.`);
        const already = () =>
          text(`The user was already asked to hand off ${workId}; their answer is pending. Do not ask again: your turn ends here.`, { endTurn: true });
        if (host.handoffCardOpen(workId)) return already();
        // A card from before hand-off rows: its yes is in the transcript. It is acted on only while nothing else has come in since (any
        // user-role entry or another card's answer), so one that was never used (the open failed) cannot open a thread long after.
        const found = await ctx.conversation.latestCard("thread_open", (c) => c.fields.length === 1 && c.fields[0].label.startsWith(`Hand off ${workId} `));
        const yes = found?.status === "answered" && (found.answers?.confirm as { value?: unknown } | undefined)?.value === true;
        const spent = found?.laterResults.some((m) => firstLine(m).startsWith(`Handed off ${workId}`)) ?? false;
        const preview = await host.handoffPreview(workId);
        if (!yes || spent || found.answerSuperseded) {
          if (!bridge.handoffs) return refuse(`Not handed off: nobody can confirm here.`);
          if (!bridge.handoffs.ask(workId, info.title, preview)) return already();
          return text(
            `Asked the user to hand off ${workId}. Your turn ends here. If they answer yes, the thread is opened for you and you are told; do not call thread_open again. If no, do not ask again unless they bring it up.`,
            { endTurn: true },
          );
        }
        try {
          return text(handedOffText(workId, await host.open(workId, handoffPointer(workId, preview), me.id)));
        } catch (e) {
          // No "Handed off" result, so an old card's yes counts again on a retry unless other input has come in since.
          return refuse(`Not handed off: ${e instanceof Error ? e.message : String(e)}. Call thread_open again to retry; the owner may be asked again.`);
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
