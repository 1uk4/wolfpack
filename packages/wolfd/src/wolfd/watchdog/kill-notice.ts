// Turns a watchdog kill batch into at most ONE runaway-killed activity event (the owner's notification and feed row).
// Orphan/cpu kills always notify; a batch of only turn-end cleanups notifies from minTurnEnd kills up (routine leftovers stay quiet).
// The same thread+reason is not announced again within dedupeMs.
import os from "node:os";
import type { ActivityDraft } from "../activity/activity-publisher.js";
import type { KillRecord } from "./runaway-watchdog.js";

export interface KillNotifierOptions {
  emit: (d: ActivityDraft) => void;
  now?: () => number;
  load?: () => number[];
  minTurnEnd?: number;
  dedupeMs?: number;
}

const CMD_MAX = 60;
/** First CMD_MAX chars of the command, one line; nothing after it (env values and long arguments never leave the host). */
function shortCommand(c: string): string {
  const one = c.replace(/\s+/g, " ").trim();
  return one.length > CMD_MAX ? `${one.slice(0, CMD_MAX)}…` : one;
}
function runtimeText(s: number): string {
  return s >= 3600 ? `${Math.round(s / 360) / 10} h` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`;
}

export function makeKillNotifier(o: KillNotifierOptions): (batch: KillRecord[]) => void {
  const now = o.now ?? Date.now;
  const minTurnEnd = o.minTurnEnd ?? 10;
  const dedupeMs = o.dedupeMs ?? 600_000;
  const load = o.load ?? (() => os.loadavg());
  const seen = new Map<string, number>();
  return (batch) => {
    if (batch.length === 0) return;
    const t = now();
    for (const [k, at] of seen) if (t - at >= dedupeMs) seen.delete(k);
    if (batch.every((k) => k.reason === "turn-end") && batch.length < minTurnEnd) return;
    const fresh = batch.filter((k) => !seen.has(`${k.thread}\u0000${k.reason}`));
    if (fresh.length === 0) return;
    for (const k of fresh) seen.set(`${k.thread}\u0000${k.reason}`, t);
    const threads = [...new Set(fresh.map((k) => k.thread))];
    const longest = fresh.reduce((a, b) => (b.runtimeS > a.runtimeS ? b : a));
    const reason = fresh.some((k) => k.reason === "orphan") ? "orphan" : fresh.some((k) => k.reason === "cpu") ? "cpu" : "turn-end";
    const command = shortCommand(longest.command);
    const l1 = Math.round((load()[0] ?? 0) * 100) / 100;
    const who = threads.length > 1 ? `${threads[0]} and ${threads.length - 1} more` : threads[0]!;
    const n = fresh.length;
    const summary = `Killed ${n} runaway process${n === 1 ? "" : "es"} \u00b7 ${who} \u00b7 ${command} \u00b7 ran ${runtimeText(longest.runtimeS)} (${reason}, killed)`;
    o.emit({
      verb: "runaway-killed",
      actor: { kind: "thread", threadId: longest.thread, ...(longest.agent ? { subagent: longest.agent } : {}) },
      detail: { count: n, summary, command, runtimeS: Math.round(longest.runtimeS), killReason: reason, load: l1 },
    });
  };
}
