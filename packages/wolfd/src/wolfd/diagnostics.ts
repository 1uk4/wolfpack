import { channel } from "node:diagnostics_channel";

const waits = channel("wolfpack:wolf.wait");

export function named<T>(wait: string, thread: string, run: () => T): T {
  if (!waits.hasSubscribers) return run();
  const t = Date.now();
  const from = performance.now();
  const pending = run();
  const done = () => waits.publish({ wait, thread, t, ms: performance.now() - from });
  if (pending instanceof Promise) void pending.then(done, done);
  return pending;
}

export const engineBatches = channel("wolfpack:wolf.engine");
export const sentEvents = channel("wolfpack:wolf.sent");
