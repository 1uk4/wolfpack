import { flushOutbox, type FlushResult, type Outbox, type OutboxItem, type OutboxSendResult } from "./outbox.js";

export interface OutboxFlusherOptions {
  outbox: Outbox;
  send: (item: OutboxItem) => Promise<OutboxSendResult>;
  log: (line: string) => void;
  /** Gap between the end of one pass and the start of the next, ms (default 5000). flushOutbox itself honours each item's nextAttemptAt. */
  intervalMs?: number;
  /** Clock for flushOutbox (tests). */
  now?: () => number;
}

export interface OutboxFlusher {
  start(): void;
  /** Stops the timer and waits for a pass in flight. */
  stop(): Promise<void>;
  /** Run one pass now (never overlaps another: a pass in flight is returned instead). */
  tick(): Promise<FlushResult | undefined>;
}

/**
 * The timer around flushOutbox for the hub-bound lanes (work, record, activity; contributions stay on the worker link).
 * One pass at a time, the next one scheduled only after the previous finished (no busy loop, no overlap).
 * Blocked and held-card status is logged when it changes, not every pass.
 */
export function createOutboxFlusher(o: OutboxFlusherOptions): OutboxFlusher {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<FlushResult | undefined> | undefined;
  let stopped = true;
  let lastStatus = "";
  const report = (r: FlushResult): void => {
    const held = o.outbox.held().length;
    const parts: string[] = [];
    if (r.blocked)
      parts.push(`blocked on ${r.blocked.id} (${r.blocked.type}, attempt ${r.blocked.attempts}, next ${r.blocked.nextAttemptAt}): ${r.blocked.lastError}`);
    if (held) parts.push(`${held} write${held === 1 ? "" : "s"} held for an owner decision`);
    const status = parts.join("; ");
    if (status !== lastStatus) o.log(status ? `[workerd] outbox: ${status}` : "[workerd] outbox: clear");
    lastStatus = status;
  };
  const pass = (): Promise<FlushResult | undefined> => {
    if (running) return running;
    running = (async () => {
      try {
        const r = await flushOutbox(o.outbox, o.send, o.now ? { now: o.now } : {});
        report(r);
        return r;
      } catch (e) {
        o.log(`[workerd] outbox flush failed: ${(e as Error).message}`);
        return undefined;
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void pass().then(schedule, schedule);
    }, o.intervalMs ?? 5000);
    timer.unref();
  };
  return {
    start() {
      if (!stopped) return;
      stopped = false;
      void pass().then(schedule, schedule);
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await running?.catch(() => undefined);
    },
    tick: pass,
  };
}
