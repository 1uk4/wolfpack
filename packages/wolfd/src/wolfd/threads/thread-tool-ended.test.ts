/** The host's toolEnded hook gets the result text and error flag of a finished tool, read from the engine's real tool_execution_end shape (entry.model[0]). */
import { createFocusStore } from "../adapters/focus-store.js";
import { describe, expect, it, vi } from "vitest";
import { ScriptedEngine } from "../testing/scripted-engine.js";
import { ThreadRuntime } from "./thread.js";

type Ended = [string, string, unknown, string, boolean];
const hostOf = (ended: Ended[]) =>
  ({
    name: "w",
    focus: createFocusStore(undefined),
    settleMs: 10,
    closing: () => false,
    emitWolf() {},
    onError() {},
    stallTimeoutMs: 0,
    den: undefined,
    toolStarted() {},
    toolEnded: (...a: Ended) => void ended.push(a),
  }) as never;

describe("toolEnded", () => {
  it("receives the result text of a thread_open call and its args, from a scripted turn", async () => {
    const ended: Ended[] = [];
    const conv = new ScriptedEngine({
      delayMs: 1,
      script: [{ kind: "tool", name: "thread_open", args: { workId: "work-wolfpack-F1" }, updates: [], result: "Handed off work-wolfpack-F1: thread t." }],
    });
    const rt = new ThreadRuntime({ id: "w/home" } as never, conv, hostOf(ended));
    await rt.attach();
    await rt.submit("go", "reject", [], { origin: "owner" });
    await vi.waitFor(() => expect(ended).toHaveLength(1));
    expect(ended[0]).toEqual(["w/home", "thread_open", { workId: "work-wolfpack-F1" }, "Handed off work-wolfpack-F1: thread t.", false]);
  });

  it("receives isError true for an error result", async () => {
    const ended: Ended[] = [];
    const queue: unknown[][] = [];
    let wake: (() => void) | undefined;
    const conv = {
      id: "1",
      async submit() {
        return { messageId: "1", disposition: "started" };
      },
      async abort() {},
      async watch() {
        return {
          snapshot: { type: "snapshot", entries: [], tools: [], nestedTools: [], compactions: [], inbox: [], agent: {}, usage: { models: {}, tools: {} } },
          batches: (async function* () {
            while (true) {
              const b = queue.shift();
              if (b) yield b;
              else await new Promise<void>((r) => (wake = r));
            }
          })(),
          stop: async () => {},
        };
      },
    };
    const rt = new ThreadRuntime({ id: "w/home" } as never, conv as never, hostOf(ended));
    await rt.attach();
    const message = {
      role: "toolResult",
      toolCallId: "c1",
      toolName: "thread_open",
      content: [{ type: "text", text: "Cannot hand off: it is a task." }],
      isError: true,
    };
    queue.push([
      { type: "tool_execution_start", toolCallId: "c1", toolName: "thread_open", args: { workId: "work-wolfpack-F2" } },
      { type: "tool_execution_end", toolCallId: "c1", toolName: "thread_open", entry: { id: 5, conversationId: 1, kind: "pi.tool_result", model: [message] } },
    ]);
    wake?.();
    await vi.waitFor(() => expect(ended).toHaveLength(1));
    expect(ended[0]![3]).toBe("Cannot hand off: it is a task.");
    expect(ended[0]![4]).toBe(true);
  });
});
