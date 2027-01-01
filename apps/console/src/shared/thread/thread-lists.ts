import { threadListItem, type ThreadWire } from "./thread-adapter.ts";

type Row = ReturnType<typeof threadListItem>;

/**
 * The sidebar list from one fetch per wolf. A wolf whose fetch failed (`threads` undefined: down, 5xx, bad body) keeps
 * its previous rows instead of failing the whole refresh. Otherwise one unreachable wolf froze the entire list, and a
 * needs-you dot on a healthy wolf could never clear.
 */
export function foldWolfThreads<P extends { meta?: string }>(
  prev: readonly P[] | null | undefined,
  results: readonly { wolf: string; threads?: readonly ThreadWire[] }[],
): (Row | P)[] {
  return results.flatMap((r): (Row | P)[] => (r.threads ? r.threads.map((t) => threadListItem(r.wolf, t)) : (prev ?? []).filter((p) => p.meta === r.wolf)));
}

type TickDoc = {
  visibilityState: string;
  addEventListener(t: "visibilitychange", f: () => void): void;
  removeEventListener(t: "visibilitychange", f: () => void): void;
};

/** Runs `tick` every `ms` while the document is visible, and once when it becomes visible again. Returns the cleanup. */
export function startVisibleTimer(tick: () => void, ms: number, doc: TickDoc): () => void {
  const run = () => {
    if (doc.visibilityState === "visible") tick();
  };
  const id = setInterval(run, ms);
  doc.addEventListener("visibilitychange", run);
  return () => {
    clearInterval(id);
    doc.removeEventListener("visibilitychange", run);
  };
}

/** The one filter for every thread list (sidebar and Threads page): archived and closed threads are not listed. Opening one by link still works. */
export function isVisibleThread(t: { archived?: boolean; closed?: boolean; status?: string }): boolean {
  return t.archived !== true && t.closed !== true;
}

export type WolfCounts = { threads: number; subagents: number };

/** Per wolf: its listed feature threads and its running sub-agents (under any thread). A wolf with no listed thread has no entry: its counts are unknown, not zero. */
export function wolfCounts(
  list: readonly { wolf: string; kind?: string; parentThreadId?: string; state?: string; status?: string; archived?: boolean; closed?: boolean }[],
): Map<string, WolfCounts> {
  const out = new Map<string, WolfCounts>();
  for (const t of list) {
    let c = out.get(t.wolf);
    if (!c) out.set(t.wolf, (c = { threads: 0, subagents: 0 }));
    if (!isVisibleThread(t)) continue;
    if (t.kind === "subagent") c.subagents += t.state === "running" || t.status === "busy" ? 1 : 0;
    else if (t.kind !== "home" && t.parentThreadId === undefined) c.threads += 1;
  }
  return out;
}
