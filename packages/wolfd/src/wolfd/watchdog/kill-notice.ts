// Turns a watchdog kill batch into at most ONE runaway-killed activity event (the owner's notification and feed row).
// Orphan/cpu kills always notify; a batch of only turn-end cleanups notifies from minTurnEnd kills up (routine leftovers stay quiet).
// Dedupe key is thread+reason: the same pair is not announced again within dedupeMs (default 10 min).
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
const SECRET_FLAG = /pass|secret|token|key|auth|bearer|cookie|credential/i;
/** One redacted token: KEY=value -> KEY=…, a 20+ char opaque string -> …. */
function redactToken(w: string): string {
  const eq = w.indexOf("=");
  if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(w.slice(0, eq))) return `${w.slice(0, eq)}=…`;
  return /^[A-Za-z0-9+/_=-]{20,}$/.test(w) ? "…" : w;
}
/** Executable basename plus arguments with secrets removed (KEY=value, values after secret-looking flags, Bearer tokens, long opaque strings), cut to CMD_MAX. */
function shortCommand(c: string): string {
  const words = c.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let hideNext = false;
  words.forEach((w, i) => {
    if (i === 0) return void out.push(w.slice(w.lastIndexOf("/") + 1));
    if (hideNext) {
      hideNext = false;
      out.push("…");
      return;
    }
    if (/^bearer$/i.test(w)) {
      out.push(w);
      hideNext = true;
      return;
    }
    if (w.startsWith("-") && !w.includes("=")) {
      out.push(w);
      hideNext = SECRET_FLAG.test(w);
      return;
    }
    if (w.startsWith("-")) {
      const k = w.slice(0, w.indexOf("="));
      out.push(SECRET_FLAG.test(k) ? `${k}=…` : redactToken(w));
      return;
    }
    out.push(redactToken(w));
  });
  const one = out.join(" ");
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
    const summary = `Killed ${n === 1 ? "1 runaway process" : `${n} runaway processes`} \u00b7 ${who} \u00b7 ${command} \u00b7 ran ${runtimeText(longest.runtimeS)} (${reason}, killed)`;
    o.emit({
      verb: "runaway-killed",
      actor: { kind: "thread", threadId: longest.thread, ...(longest.agent ? { subagent: longest.agent } : {}) },
      detail: { count: n, summary, command, runtimeS: Math.round(longest.runtimeS), killReason: reason, load: l1 },
    });
  };
}
