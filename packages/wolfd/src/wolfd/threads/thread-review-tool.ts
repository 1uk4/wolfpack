/**
 * `thread_review(workId)`: the home thread's one-call digest of a handed-off feature. The work item is the channel, so the
 * digest joins the Work API (feature, child tasks, ledger, Record) with what wolfd knows of the feature's own thread
 * (status, branch, opener, last assistant reply, open asks). Read-only; markdown sized for the model's context (< 4k chars).
 * Home thread only: wolfd refuses any other caller, and SPAWN_TOOLS keeps it from sub-agents.
 */
import { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
import type { Extension } from "@earendil-works/pi-durable";
import { Type, defineExtension, defineTool, type ToolResult } from "@wolfpack/engine/extension";
import { memory } from "../adapters/memory.js";

/** What wolfd knows of one feature thread. */
export interface ThreadReviewFacts {
  status: "idle" | "busy" | "needs-you";
  branch?: string;
  /** The `branch-base:` ref the branch was cut from (origin/<ref>); absent when cut from the home branch. */
  baseRef?: string;
  /** Where this thread merges its own PRs: baseRef, else the branch it was cut from (see mergeTarget). */
  mergeTarget?: string;
  /** True when task_done in this thread ships without the owner card (`autoship: tasks` in the feature's document). */
  autoship?: boolean;
  /** `git log -1 --format=%h %s` in the thread's worktree. */
  lastCommit?: string;
  openerThreadId?: string;
  /** True when this thread was opened by the caller (home). */
  openedByCaller: boolean;
  closed?: boolean;
  lastReply?: string;
  /** Labels of the thread's own pending cards, oldest first. */
  openAsks: string[];
}

/** undefined: the feature has no thread. `refusal`: the caller may not review. */
export type ThreadReviewAnswer = ThreadReviewFacts | { refusal: string } | undefined;

/** Late-bound handle to wolfd's thread state (like AskBridge): the tools are installed before the server exists. */
export class ThreadReviewBridge {
  host?: { facts(callerConversationId: string, workId: string): Promise<ThreadReviewAnswer> };
}

const REPLY_MAX = 1200;
const LINE_MAX = 160;
const RECENT = 5;
const DIGEST_MAX = 3900;
const ASKS_MAX = 3;

const chars = (s: string): string[] => Array.from(s); // code points: never cut a surrogate pair
const clip = (s: string, n: number): string => {
  const c = chars(s.replace(/\s+/g, " ").trim());
  return c.length > n ? `${c.slice(0, n - 1).join("")}…` : c.join("");
};
/** The tail of a long reply (its conclusion), blank-line runs collapsed. */
const tail = (s: string, n: number): string => {
  const c = chars(
    s
      .replace(/\r/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );
  return c.length > n
    ? `…${c
        .slice(c.length - n + 1)
        .join("")
        .trimStart()}`
    : c.join("");
};
const lastLines = (lines: string[] | undefined, n: number): string[] =>
  (lines ?? [])
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-n)
    .map((l) => clip(l, LINE_MAX));

/**
 * The newest PR url in the feature's notes (the thread task_notes it at the end of the feature); no gh call. Host-agnostic
 * (any forge's `/pull/<n>`); within a note the LAST match wins, and it stops at the number so trailing `)`, `.`, `,` are dropped.
 */
export const prUrlOf = (log: string[] | undefined): string | undefined => {
  for (const l of [...(log ?? [])].reverse()) {
    const all = [...l.matchAll(/https:\/\/[^\s<>()]+\/pull\/\d+/g)];
    if (all.length) return all[all.length - 1]![0];
  }
  return undefined;
};

const STATE: Record<ThreadReviewFacts["status"], string> = { busy: "working", "needs-you": "waiting on you", idle: "idle" };

/** A section's header and as many items as fit `budget` characters, then "…and N more <noun>". */
function fit(header: string, items: string[], noun: string, budget: number): string[] {
  if (!items.length) return [];
  const out = ["", header];
  let used = header.length + 2;
  let shown = 0;
  for (const it of items) {
    if (used + it.length + 1 > budget - 40 && shown < items.length) break;
    out.push(it);
    used += it.length + 1;
    shown++;
  }
  if (shown < items.length) out.push(`- …and ${items.length - shown} more ${noun}`);
  return out;
}

export async function reviewDigest(
  workId: string,
  callerConversationId: string,
  bridge: ThreadReviewBridge,
  work: { endpoint?: string; token?: string },
): Promise<{ text: string; isError?: true }> {
  if (!memory().isWorkId(workId) || !/^work-[A-Za-z0-9]+-[A-Za-z0-9]+$/.test(workId))
    return { text: `thread_review: "${workId}" is not a work item id (work-<domain>-<id>).`, isError: true };
  let answer: ThreadReviewAnswer;
  let threadProblem: string | undefined;
  try {
    answer = await bridge.host?.facts(callerConversationId, workId);
  } catch (e) {
    threadProblem = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 160);
  }
  if (answer && "refusal" in answer) return { text: `thread_review: ${answer.refusal}`, isError: true };
  const facts = answer;
  const rec = await memory().readWorkRecord(workId, work);
  if (rec.kind === "ok" && rec.value.kind !== "feature")
    return { text: `thread_review: ${workId} is a ${rec.value.kind || "work item"}, not a feature; only features have a feature thread.`, isError: true };
  if (rec.kind !== "ok" && !facts) {
    const why = rec.kind === "not_found" ? "does not exist" : `could not be read (${rec.kind === "error" ? rec.message : "Work API not configured"})`;
    return {
      text: `thread_review: ${workId} ${why}${threadProblem ? `; the thread state is also unavailable (${threadProblem})` : ", and it has no feature thread"}.`,
      isError: true,
    };
  }

  const head: string[] = [];
  if (rec.kind === "ok") head.push(`# Review: ${workId} ${clip(rec.value.title, LINE_MAX)}`, `Stage: ${rec.value.stage}`);
  else
    head.push(
      `# Review: ${workId}`,
      `Work item unavailable: ${rec.kind === "not_found" ? "not found" : rec.kind === "error" ? rec.message : "Work API not configured"}`,
    );

  if (threadProblem) head.push("", `Thread: unavailable (${threadProblem}).`);
  else if (!facts) head.push("", `Thread: none yet. ${workId} has no feature thread on this wolf; nothing was handed off, so there is no reply to read.`);
  else {
    const who = facts.openedByCaller ? "opened by this home" : facts.openerThreadId ? `opened by ${facts.openerThreadId}` : "no opener recorded";
    const prUrl = prUrlOf(rec.kind === "ok" ? rec.value.log : undefined);
    head.push(
      "",
      `Thread: ${facts.closed ? "closed (graduated)" : STATE[facts.status]}, branch ${facts.branch ?? "none yet"}${facts.baseRef ? `, base ${facts.baseRef}` : ""}${facts.mergeTarget ? `, merges into ${facts.mergeTarget}` : ""}${facts.autoship ? ", autoship tasks" : ""}, ${who}.`,
    );
    if (facts.lastCommit) head.push(`Last commit: ${clip(facts.lastCommit, LINE_MAX)}`);
    if (prUrl) head.push(`PR: ${prUrl}`);
  }

  // The reply and the asks are the point of a review: build them first and keep them whole; the rest shrinks to fit.
  const tailLines: string[] = [];
  if (facts) {
    if (facts.openAsks.length) {
      const asks = facts.openAsks.slice(0, ASKS_MAX).map((q) => `- ${clip(q, LINE_MAX)}`);
      if (facts.openAsks.length > ASKS_MAX) asks.push(`- …and ${facts.openAsks.length - ASKS_MAX} more asks`);
      tailLines.push("", `Unanswered asks (${facts.openAsks.length}):`, ...asks);
    }
    tailLines.push("", "Last reply:", facts.lastReply?.trim() ? tail(facts.lastReply, REPLY_MAX) : "(no reply)");
  }

  const mid: string[] = [];
  if (rec.kind === "ok") {
    const w = rec.value;
    const kids = (w.children ?? []).map((c) => `- ${c.id} [${c.stage}] ${clip(c.title, 90)}`);
    const log = lastLines(w.log, RECENT).map((l) => `- ${l}`);
    const record = lastLines(
      w.record.split("\n").map((l) => l.replace(/^\s*[-*]\s+/, "")),
      RECENT,
    ).map((l) => `- ${l}`);
    let left = DIGEST_MAX - head.join("\n").length - tailLines.join("\n").length - 3;
    const kidsOut = fit(`Tasks (${kids.length}${w.childrenTruncated ? "+" : ""}):`, kids, "tasks", Math.floor(left * 0.5));
    left -= kidsOut.join("\n").length;
    const logOut = fit("Recent notes:", log, "notes", Math.floor(left * 0.5));
    left -= logOut.join("\n").length;
    const recOut = fit("Record (latest):", record, "lines", left);
    mid.push(...kidsOut, ...logOut, ...recOut);
  }

  const text = [...head, ...mid, ...tailLines].join("\n");
  return {
    text:
      chars(text).length > DIGEST_MAX
        ? `${chars(text)
            .slice(0, DIGEST_MAX - 1)
            .join("")}…`
        : text,
  };
}

export function createThreadReviewExtension(
  bridge: ThreadReviewBridge,
  config: { wolfDen: string; wolfName: string; onCardTool?: (name: string) => void; work?: () => { endpoint?: string; token?: string } },
): Extension {
  const tool = defineTool({
    name: "thread_review",
    description:
      "Home thread only. Review a feature you handed off: one compact digest of the work item (stage, child tasks with stages, recent notes and Record lines) and its feature thread (working, waiting on you or idle; branch; whether this home opened it; the thread's last reply; unanswered asks). " +
      "Use it when the owner asks how a handed-off feature is going. Read-only. A feature with no thread says so; if the Work API is down you still get the thread part.",
    parameters: Type.Object({ workId: Type.String({ description: "Full work item id of the feature, e.g. work-wolfpack-vUz5Zuy." }) }),
    execute: async (args, ctx): Promise<ToolResult> => {
      const a = args as { workId: string };
      const work = config.work?.() ?? { endpoint: process.env.WORK_ENDPOINT, token: process.env.WORK_TOKEN };
      const r = await reviewDigest(a.workId.trim(), String(ctx.conversationId), bridge, work);
      return { content: [{ type: "text", text: r.text }], ...(r.isError ? { isError: true } : {}) };
    },
  });
  return adaptToDurable(defineExtension({ name: "wolfd-thread-review", tools: [tool] }), config);
}
