// Pin persistence for the thread page. Ported from components/thread/task-pin.tsx (provenance c), same storage keys.
// The owner's x on the task chip hides it for THAT item only (remembered per thread, so binding another item shows it again).
// The agent's pin({objectId: "task", pinned}) calls share this state (latest wins); each call is applied once per thread.
export type AgentTaskPin = { callId: string; pinned: boolean };

const HIDDEN_KEY = "wp.task-pin.hidden.v1";
const APPLIED_KEY = "wp.task-pin.agent-applied.v1";
let hiddenMemory: Record<string, string> = {};
let appliedMemory: Record<string, string> = {};

function read(key: string, memory: Record<string, string>): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? { ...memory, ...(v as Record<string, string>) } : memory;
  } catch {
    return memory;
  }
}
function write(key: string, next: Record<string, string>): void {
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* memory only */
  }
}

export function isTaskHidden(threadId: string, bound: string | undefined): boolean {
  return bound !== undefined && read(HIDDEN_KEY, hiddenMemory)[threadId] === bound;
}

/** The owner's x: hide the chip for the bound item. Never changes the binding. */
export function hideTask(threadId: string, bound: string | undefined): void {
  if (bound === undefined) return;
  hiddenMemory = { ...read(HIDDEN_KEY, hiddenMemory), [threadId]: bound };
  write(HIDDEN_KEY, hiddenMemory);
}

/** Header control: bring the chip back. */
export function showTask(threadId: string): void {
  const { [threadId]: _drop, ...rest } = read(HIDDEN_KEY, hiddenMemory);
  hiddenMemory = rest;
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(rest));
  } catch {
    /* memory only */
  }
}

/** The last successful task-pin tool call in the transcript, or undefined. */
export function lastAgentTaskPin(messages: ReadonlyArray<{ role: string; parts: ReadonlyArray<Record<string, unknown>> }>): AgentTaskPin | undefined {
  let last: AgentTaskPin | undefined;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const p of m.parts) {
      if (p.type !== "tool-pin" || p.state !== "output-available" || typeof p.toolCallId !== "string") continue;
      const i = p.input as { objectId?: unknown; pinned?: unknown } | undefined;
      if (i?.objectId === "task" && typeof i.pinned === "boolean") last = { callId: p.toolCallId, pinned: i.pinned };
    }
  }
  return last;
}

/** Apply the agent's latest task-pin call once (hide or show). Never changes the binding. */
export function applyAgentTaskPin(threadId: string, bound: string | undefined, last: AgentTaskPin | undefined): void {
  if (!last || bound === undefined) return;
  const applied = read(APPLIED_KEY, appliedMemory);
  if (applied[threadId] === last.callId) return;
  appliedMemory = { ...applied, [threadId]: last.callId };
  write(APPLIED_KEY, appliedMemory);
  if (last.pinned) showTask(threadId);
  else hideTask(threadId, bound);
}

/** Test hook: forget the in-memory copies (storage stays). */
export function resetPinPersist(): void {
  hiddenMemory = {};
  appliedMemory = {};
}
