import { randomUUID } from "node:crypto";

const OPERATOR = "(operator)";
const ADMINISTRATOR = "(administrator)";
const REFUSALS_A_MINUTE = 20;
const CALLS_A_MINUTE = 60;

export interface Entry {
  user: string | undefined;
  root?: boolean | undefined;
  op: string;
  outcome: "started" | "ok" | "refused" | "failed" | "timed out";
  ran?: boolean;
  /** Set on a call's lines when `start` wrote its first one, which already counted it. */
  callId?: string | undefined;
  reason?: string | undefined;
  service?: string | undefined;
  tool?: string | undefined;
  change?: string | undefined;
  version?: number | undefined;
  changeId?: string | undefined;
  target?: string | undefined;
}

interface Count {
  service: string | undefined;
  tool: string | undefined;
  outcome: Entry["outcome"];
  count: number;
}

export function createLog(write: (line: string) => void) {
  const minutes = new Map<string, { refusals: number; dropped: number; calls: number; summed: Map<string, Count>; timer: NodeJS.Timeout }>();

  const end = (user: string) => {
    const past = minutes.get(user)!;
    minutes.delete(user);
    clearTimeout(past.timer);
    if (past.summed.size) write(JSON.stringify({ user, op: "log", reason: "calls summarised", calls: [...past.summed.values()] }));
    if (past.dropped) write(JSON.stringify({ user, op: "log", outcome: "refused", reason: "lines dropped", dropped: past.dropped }));
  };

  const minute = (user: string) => {
    let now = minutes.get(user);
    if (!now) minutes.set(user, (now = { refusals: 0, dropped: 0, calls: 0, summed: new Map(), timer: setTimeout(() => end(user), 60_000).unref() }));
    return now;
  };

  const note = ({ user, root, op, service, tool, outcome, reason, ran, callId, ...change }: Entry): void => {
    if (user !== undefined && ran && callId === undefined) {
      const now = minute(user);
      if (now.calls >= CALLS_A_MINUTE) {
        const key = JSON.stringify([service, tool, outcome]);
        const sum = now.summed.get(key) ?? { service, tool, outcome, count: 0 };
        sum.count++;
        return void now.summed.set(key, sum);
      }
      now.calls++;
    } else if (user !== undefined && !ran && outcome !== "ok") {
      const now = minute(user);
      if (now.refusals >= REFUSALS_A_MINUTE) return void now.dropped++;
      now.refusals++;
    }
    write(JSON.stringify({ user: user ?? (root ? ADMINISTRATOR : OPERATOR), op, service, tool, outcome, reason: reason ?? null, ...change, callId }));
  };

  /** The line before a call runs. Returns its ID, or nothing when the user's calls of this minute are used up. */
  const start = (user: string, service: string, tool: string): string | undefined => {
    const now = minute(user);
    if (now.calls >= CALLS_A_MINUTE) return undefined;
    now.calls++;
    const callId = randomUUID();
    write(JSON.stringify({ user, op: "call", service, tool, outcome: "started", reason: null, callId }));
    return callId;
  };

  return Object.assign(note, { start, flush: () => [...minutes.keys()].forEach(end) });
}
