/**
 * How an owner interrupt (Stop or Steer) is worded for the model: a note entry names each cut tool call, a short form of its
 * arguments and that it was interrupted, so the next step checks state first (e.g. `git status` after a cut command).
 * The log of running calls is per engine (an extension on that engine's registry), never module state.
 */
import { defineExtension, hook, ToolTask, type Extension } from "@earendil-works/pi-durable";

/** Entry kinds of the interrupt notes: model context only, never owner talk (memory skips them, the transcript hides them). */
export const CUT_NOTE_KIND = "wolfpack.cut-note";
export const STOP_FINAL_KIND = "wolfpack.stop-final";

export type CutKind = "stop" | "steer";

export interface RunningCall {
  conversationId: string;
  id: string;
  name: string;
  args: unknown;
  startedAt: number;
}

export interface CutLog {
  extension: Extension;
  /** Tool calls of this conversation that have started and not finished. */
  running(conversationId: string): RunningCall[];
  /** Drops what is left of a conversation's running calls (an idle conversation runs none). */
  forget(conversationId: string): void;
}

export function createCutLog(now: () => number = Date.now): CutLog {
  const calls = new Map<string, RunningCall>();
  const extension = defineExtension({
    name: "wolfpack-cut-log",
    hooks: [
      hook(ToolTask, {
        beforeTool: (call, api) => {
          if (!call.parent)
            calls.set(call.id, { conversationId: String(api.conversationId), id: call.id, name: call.name, args: call.arguments, startedAt: now() });
          return undefined;
        },
        afterTool: (call) => {
          calls.delete(call.id);
          return undefined;
        },
      }),
    ],
  });
  return {
    extension,
    running: (conversationId) => [...calls.values()].filter((c) => c.conversationId === conversationId),
    forget: (conversationId) => {
      for (const [id, c] of calls) if (c.conversationId === conversationId) calls.delete(id);
    },
  };
}

const ARG_LIMIT = 80;

function shortArgs(tool: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const raw = tool === "bash" && typeof a.command === "string" ? a.command : JSON.stringify(args ?? {});
  const one = raw.replace(/\s+/g, " ").trim();
  return one.length > ARG_LIMIT ? `${one.slice(0, ARG_LIMIT - 1)}…` : one;
}

/** The text of a cut call's result; `partial` (output so far) comes first when present. */
export function describeCut(tool: string, args: unknown, elapsedMs: number, kind: CutKind, partial?: string): string {
  const head = `interrupted by owner (${kind}): ${tool} \`${shortArgs(tool, args)}\` (killed after ${(elapsedMs / 1000).toFixed(1)}s). State unknown: check it first (e.g. git status).`;
  return partial?.trim() ? `${partial.trimEnd()}\n\n${head}` : head;
}

/** Replaces pi-durable's own "Tool X was aborted" block in a cut call's result text with the cut wording. */
export function replaceAbortText(text: string, head: string): string {
  return text.replace(/<harness>\n\[error\] Tool \S+ was aborted\n<\/harness>/, head);
}
