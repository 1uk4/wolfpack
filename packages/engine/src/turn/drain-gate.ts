import { CompactionTask, defineExtension, GenerationTask, hook, ToolTask, type Extension, type TaskId } from "@earendil-works/pi-durable";

export type DrainHold = "loops" | "all";

export interface DrainRequest {
  id: string;
  hold: DrainHold;
  leaseSeconds: number;
  limitSeconds?: number;
}

export interface DrainWait {
  kind: "command" | "tool" | "model";
  conversationId: string;
  what?: string;
  callId?: string;
}

export type DrainStatus =
  | { draining: false }
  | {
      draining: true;
      id: string;
      hold: DrainHold;
      state: "waiting" | "drained" | "timed-out";
      deadline: number;
      waiting: DrainWait[];
      held: number;
    };

export interface DrainGate {
  extension: Extension;
  start(request: DrainRequest): DrainStatus;
  cancel(id?: string): boolean;
  status(): DrainStatus;
  heldAt(conversationId: string): number | undefined;
  parked(conversationId: string): boolean;
  setExempt(exempt: (conversationId: string) => boolean): void;
  now(): number;
}

export interface DrainGateOptions {
  settled: (task: TaskId) => Promise<unknown>;
  onCommit: (listener: (written: readonly TaskId[]) => void) => unknown;
  now?: () => number;
}

const DEFAULT_LIMIT_SECONDS = 1800;

export function createDrainGate({ settled, onCommit, now = Date.now }: DrainGateOptions): DrainGate {
  let drain: { id: string; hold: DrainHold; leaseUntil: number; deadline: number; lease: NodeJS.Timeout } | undefined;
  let exempt: (conversationId: string) => boolean = () => false;
  const holds = new Map<string, number>();
  const released = new Map<string, number>();
  const heldCalls = () => [...holds.values()].reduce((sum, n) => sum + n, 0);
  const running = new Map<TaskId, DrainWait>();
  const answered = new Set<TaskId>();
  onCommit((written) => {
    for (const task of written) if (answered.delete(task)) running.delete(task);
  });
  const waiters = new Set<() => void>();
  const wake = () => {
    for (const w of waiters) w();
  };
  const end = () => {
    clearTimeout(drain?.lease);
    drain = undefined;
    wake();
  };
  const current = () => {
    if (drain && now() >= drain.leaseUntil) end();
    return drain;
  };

  const hold = async (conversationId: string, signal: AbortSignal | undefined) => {
    const holding = () => current()?.hold === "all" && !exempt(conversationId);
    while (holding()) {
      signal?.throwIfAborted();
      holds.set(conversationId, (holds.get(conversationId) ?? 0) + 1);
      let waiter!: () => void;
      try {
        await new Promise<void>((resolve) => {
          waiter = resolve;
          waiters.add(waiter);
          signal?.addEventListener("abort", waiter, { once: true });
        });
      } finally {
        const left = holds.get(conversationId)! - 1;
        if (left) holds.set(conversationId, left);
        else holds.delete(conversationId);
        released.set(conversationId, now());
        waiters.delete(waiter);
        signal?.removeEventListener("abort", waiter);
      }
    }
    signal?.throwIfAborted();
  };

  const track = (task: TaskId, wait: DrainWait) => {
    const known = running.has(task);
    running.set(task, wait);
    if (!known)
      void settled(task)
        .catch(() => {})
        .finally(() => running.delete(task));
  };

  const extension = defineExtension({
    name: "wolfpack-drain-gate",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          if (call.parent) return undefined;
          const conversationId = String(api.conversationId);
          await hold(conversationId, context.abortSignal);
          const kind = call.name === "bash" ? "command" : "tool";
          track(api.taskId, { kind, conversationId, what: call.name, callId: call.id });
          return undefined;
        },
      }),
      hook(GenerationTask, {
        beforeRequest: async (_request, api, context) => {
          const conversationId = String(api.conversationId);
          answered.delete(api.taskId);
          running.delete(api.taskId);
          await hold(conversationId, context.abortSignal);
          track(api.taskId, { kind: "model", conversationId });
          return undefined;
        },
        afterResponse: (_message, api) => {
          if (running.has(api.taskId)) answered.add(api.taskId);
        },
      }),
      hook(CompactionTask, {
        beforeCompact: async (_compaction, api, context) => {
          const conversationId = String(api.conversationId);
          await hold(conversationId, context.abortSignal);
          track(api.taskId, { kind: "model", conversationId });
          return undefined;
        },
      }),
    ],
  });

  const status = (): DrainStatus => {
    const d = current();
    if (!d) return { draining: false };
    const state = d.hold === "all" && running.size === 0 ? "drained" : now() >= d.deadline ? "timed-out" : "waiting";
    return { draining: true, id: d.id, hold: d.hold, state, deadline: d.deadline, waiting: [...running.values()], held: heldCalls() };
  };

  return {
    extension,
    start({ id, hold: level, leaseSeconds, limitSeconds = DEFAULT_LIMIT_SECONDS }) {
      const previous = current();
      clearTimeout(previous?.lease);
      const lease = setTimeout(end, leaseSeconds * 1000);
      lease.unref();
      const deadline = previous?.deadline ?? now() + limitSeconds * 1000;
      drain = { id, hold: level, leaseUntil: now() + leaseSeconds * 1000, deadline, lease };
      wake();
      return status();
    },
    cancel(id) {
      const d = current();
      if (!d || (id !== undefined && id !== d.id)) return false;
      end();
      return true;
    },
    status,
    now,
    parked: (conversationId) =>
      current()?.hold === "all" && holds.has(conversationId) && ![...running.values()].some((w) => w.conversationId === conversationId),
    heldAt: (conversationId) => (holds.has(conversationId) ? now() : released.get(conversationId)),
    setExempt(next) {
      exempt = next;
      wake();
    },
  };
}
