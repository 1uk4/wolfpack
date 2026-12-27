/**
 * Handoff result: the home thread's `thread_open` tool result, parsed. PURE.
 * Success text: `Handed off <work id>: thread <tid>, branch <b>, created|reused, pointer …`.
 * The thread id is only in that text. Anything else (refusal, "Not handed off", error) is not a handoff.
 */
import { isFullWorkId, shortWorkId } from "../../../shared/ui/work-id.ts";
import type { ToolEntry } from "./tool-rows.ts";

export interface HandoffResult {
  workId: string;
  threadId: string;
  /** Absent when the result says `(none)`. */
  branch?: string;
  created: boolean;
  /** False when the result says `pointer not accepted`: the thread exists but the brief was not delivered. */
  pointerAccepted: boolean;
}

const HANDED_OFF = /^Handed off (work-[\w-]+): thread (\S+?), branch (.+?), (created|reused), pointer (accepted|not accepted)/;

/** The "Handed off …" sentence: a `thread_open` result in older transcripts, and the start of wolfd's opened notice (thread-message.ts). */
export function parseHandedOff(text: string): HandoffResult | null {
  const m = HANDED_OFF.exec(text.trimStart());
  if (!m) return null;
  const branch = m[3]!;
  return { workId: m[1]!, threadId: m[2]!, ...(branch === "(none)" ? {} : { branch }), created: m[4] === "created", pointerAccepted: m[5] === "accepted" };
}

/** The words the hand-off card shows, one per block: the card draws them and find searches them. */
export function handoffCardText(h: HandoffResult): { title: string; work: string; thread: string; warning?: string } {
  return {
    title: h.created ? "Handed off" : "Handed off again",
    work: isFullWorkId(h.workId) ? shortWorkId(h.workId) : h.workId,
    thread: `thread ${h.threadId}${h.branch ? ` · ${h.branch}` : ""}`,
    ...(h.pointerAccepted ? {} : { warning: "Brief not delivered" }),
  };
}

export function parseHandoffResult(entry: Pick<ToolEntry, "name" | "status" | "result">): HandoffResult | null {
  if (entry.name !== "thread_open" || entry.status !== "done" || !entry.result) return null;
  return parseHandedOff(entry.result);
}
