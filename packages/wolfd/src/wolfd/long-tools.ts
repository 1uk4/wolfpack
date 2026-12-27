/** Long-running tool calls: tells the console and the log about a tool that has run for minutes. */
import type { ThreadHost } from "./threads/thread-host.js";

const LONG_TOOL_MS = 5 * 60_000;

/**
 * A tool call in flight past LONG_TOOL_MS: tell the console (wolf event `thread.tool-running`) and log once per call with the thread id.
 * Re-sent at most every LONG_TOOL_MS per call, whatever the stall timeout is. `reported` holds each call's last report and is updated here.
 */
export function reportLongTools(
  threadId: string,
  running: Iterable<[callId: string, tool: { name: string; at: number }]>,
  reported: Map<string, number>,
  emitWolf: ThreadHost["emitWolf"],
): void {
  const now = Date.now();
  for (const [callId, t] of running) {
    if (now - t.at < LONG_TOOL_MS) continue;
    const last = reported.get(callId);
    if (last !== undefined && now - last < LONG_TOOL_MS) continue;
    reported.set(callId, now);
    const seconds = Math.round((now - t.at) / 1000);
    if (last === undefined) console.warn(`[thread ${threadId}] tool ${t.name} (${callId}) running for ${seconds}s`);
    try {
      emitWolf({ type: "thread.tool-running", data: { threadId, toolName: t.name, callId, seconds } });
    } catch {
      /* observer only */
    }
  }
}
