// OS notice when a wolf has answered: a thread of the owner's that was working and is now idle. A thread that stops because it needs the
// owner is NOT a reply here: the needs-you bell notifies that one, so the owner is never told twice.
import type { AnyThreadSummary } from "@wolfpack/protocol";

export interface ReplyNotice {
  id: string;
  wolf: string;
  title: string;
  /** Names the turn that ended, so each reply has its own tab-claim key: the turn's start when the hub sent it, else a 30 s bucket (tabs poll within seconds of each other). */
  turn: string;
}

/** The threads that went from busy to idle between two reads. Sub-agents, closed threads and a thread seen for the first time never count. */
export function finishedReplies(before: readonly AnyThreadSummary[] | null, after: readonly AnyThreadSummary[]): ReplyNotice[] {
  if (!before) return [];
  const was = new Map(before.map((t) => [t.id, t.status] as const));
  return after
    .filter((t) => was.get(t.id) === "busy" && t.status === "idle" && t.parentThreadId === undefined && t.kind !== "subagent" && !t.closed)
    .map((t) => ({
      id: t.id,
      wolf: t.wolf,
      title: t.title,
      turn: before.find((b) => b.id === t.id)?.turnStartedAt ?? String(Math.floor(Date.now() / 30_000)),
    }));
}

/** The first non-empty line of the reply, trimmed and capped at 140 characters with an ellipsis (the notification body). */
export function replyBody(text: string, max = 140): string {
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}\u2026` : line;
}

/** The part of Web Locks `claimOnce` needs (navigator.locks satisfies it). */
export interface TabLocks {
  request(name: string, options: { ifAvailable: true }, callback: (lock: object | null) => Promise<void>): Promise<unknown>;
}

/**
 * One notification per reply across browser tabs (the old console's rule): the tab that wins a Web Lock named after the reply's key delivers,
 * and keeps the lock for the page's life so a tab judging later finds it taken. No Web Locks, or a failing one: deliver.
 */
export async function claimOnce(locks: TabLocks | undefined, key: string, deliver: () => void): Promise<void> {
  if (!locks) return deliver();
  let decided = false;
  let decide: () => void = () => {};
  const settled = new Promise<void>((resolve) => (decide = resolve));
  try {
    const requested = locks.request(`wolfpack-reply:${key}`, { ifAvailable: true }, async (lock) => {
      decided = true;
      decide();
      if (!lock) return;
      deliver();
      await new Promise<void>(() => {});
    });
    requested.catch(() => {});
    await Promise.race([settled, requested]);
  } catch {
    if (!decided) deliver();
  }
}
