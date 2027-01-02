export class TooBusy extends Error {
  constructor() {
    super("too busy");
  }
}

export interface ListLimits {
  atOnce: number;
  waitMs: number;
  listMs: number;
  keepMs?: number;
}

export function listTurns({ atOnce, waitMs, listMs, keepMs = 10_000 }: ListLimits) {
  // The order of the users in this map is the order of their turns.
  const waiting = new Map<string, (() => void)[]>();
  const busy = new Set<string>();
  const kept = new Map<string, NodeJS.Timeout>();

  const serve = () => {
    for (const [user, queue] of waiting) {
      if (busy.size >= atOnce) return;
      if (busy.has(user) || !queue.length) continue;
      const start = queue.shift()!;
      waiting.delete(user);
      if (queue.length) waiting.set(user, queue);
      busy.add(user);
      start();
    }
  };

  const turn = (user: string, signal: AbortSignal, first: boolean) =>
    new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      clearTimeout(kept.get(user));
      kept.delete(user);
      const queue = waiting.get(user) ?? [];
      const leave = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", giveUp);
      };
      const start = () => {
        leave();
        resolve();
      };
      const giveUp = () => {
        leave();
        queue.splice(queue.indexOf(start), 1);
        if (!queue.length) {
          if (signal.aborted) waiting.delete(user);
          else kept.set(user, setTimeout(() => waiting.delete(user), keepMs).unref());
        }
        reject(signal.aborted ? signal.reason : new TooBusy());
      };
      const timer = setTimeout(giveUp, waitMs);
      signal.addEventListener("abort", giveUp, { once: true });
      queue[first ? "unshift" : "push"](start);
      waiting.set(user, queue);
      serve();
    });

  /** `read` gets `signal`, also aborted when the list takes too long. It stays usable after `read` settled. */
  return async <T>(user: string, signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>, first = false): Promise<T> => {
    await turn(user, signal, first);
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), listMs);
    try {
      return await read(AbortSignal.any([signal, late.signal]));
    } finally {
      clearTimeout(timer);
      busy.delete(user);
      // Whoever just had a turn goes behind those who wait.
      const mine = waiting.get(user);
      if (mine && waiting.delete(user)) waiting.set(user, mine);
      serve();
    }
  };
}
