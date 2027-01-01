import type { AnyThreadSummary } from "@wolfpack/protocol";
import { isVisibleThread } from "../../thread/thread-lists";
import { isRunning } from "./helper-row";
import { threadScore } from "../sidebar-search";
import { failureKey } from "../seen-failures";

export interface Entry {
  t: AnyThreadSummary;
  kids: AnyThreadSummary[];
  /** All listed helpers, and those running, whatever the search shows. */
  helpers: number;
  running: number;
}
export interface Group {
  wolf: string;
  rows: Entry[];
}

export function groupThreads(list: readonly AnyThreadSummary[], filter: string, onlyWolf: string | undefined, seenFailures: ReadonlySet<string>): Group[] {
  const listed = (k: AnyThreadSummary) =>
    isVisibleThread(k) && k.state !== "done" && k.state !== "stopped" && !(k.state === "failed" && seenFailures.has(failureKey(k)));
  const q = filter.trim().toLowerCase();
  const score = (t: AnyThreadSummary) => threadScore(t, q);
  const tops = list.filter((t) => t.parentThreadId === undefined && isVisibleThread(t) && (!onlyWolf || t.wolf === onlyWolf));
  const byWolf = new Map<string, AnyThreadSummary[]>();
  for (const t of tops) byWolf.set(t.wolf, [...(byWolf.get(t.wolf) ?? []), t]);
  const ranked = [...byWolf.entries()]
    .map(([wolf, rows]) => {
      const scored = [...rows.filter((t) => t.kind === "home"), ...rows.filter((t) => t.kind !== "home")].flatMap((t) => {
        const kids = list.filter((k) => k.parentThreadId === t.id && listed(k) && score(k) !== null).sort((a, b) => (score(b) ?? 0) - (score(a) ?? 0));
        const own = score(t);
        const best = Math.max(own ?? -1, ...kids.map((k) => score(k) ?? -1));
        const helpers = list.filter((k) => k.parentThreadId === t.id && listed(k));
        return best >= 0 ? [{ t, kids, best, helpers: helpers.length, running: helpers.filter(isRunning).length }] : [];
      });
      // Searching puts the best match first; with no search the list keeps its order.
      const sorted =
        q === ""
          ? scored
          : scored
              .map((r, i) => ({ r, i }))
              .sort((a, b) => b.r.best - a.r.best || a.i - b.i)
              .map((x) => x.r);
      return { wolf, rows: sorted.map(({ best: _, ...r }) => r), best: Math.max(-1, ...sorted.map((r) => r.best)) };
    })
    .filter((g) => g.rows.length > 0);
  return q === ""
    ? ranked
    : ranked
        .map((g, i) => ({ g, i }))
        .sort((a, b) => b.g.best - a.g.best || a.i - b.i)
        .map((x) => x.g);
}
