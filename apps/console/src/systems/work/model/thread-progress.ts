// done/total of each feature's tasks from a workspace's live work rows, for the thread ring in the sidebar. Pure.
// Shipped, live and graduated count as done; archived children are in neither number. The caller loads the retired list too, so graduated children are counted.
const DONE = new Set(["shipped", "live", "graduated"]);

export interface Tally {
  done: number;
  total: number;
}
interface Row {
  id: string;
  stage: string;
  partOf?: string | null | undefined;
  archived?: boolean | undefined;
}

export function tasksByParent(rows: readonly Row[]): Map<string, Tally> {
  const out = new Map<string, Tally>();
  for (const r of rows) {
    if (!r.partOf || r.archived || r.stage === "archived") continue;
    const t = out.get(r.partOf) ?? { done: 0, total: 0 };
    t.total++;
    if (DONE.has(r.stage)) t.done++;
    out.set(r.partOf, t);
  }
  return out;
}

/** The workspace a full work id belongs to: `work-<domain>-<short>`; the short id has no hyphen, so a hyphenated domain parses. */
export const domainOfWorkId = (id: string): string | null => /^work-(.+)-[^-]+$/.exec(id)?.[1] ?? null;
