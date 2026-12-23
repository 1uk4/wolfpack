// Pure helpers for the Usage tables: the section tree in display order and the short date text. Browser-safe: no IO.
import type { Answer, Api } from "../../../shared/sdk";
import { kbRelativeTime } from "./kb";

export type KbUsage = Answer<Api["kb"]["usage"]>;
export type UsageSection = KbUsage["sections"][number];
export type UsageEntry = KbUsage["entries"][number];
export type UsageRowNode = { section: UsageSection; depth: number; entries: UsageEntry[] };

/** Sections depth-first (parents before children, siblings by title), each with the entries placed directly in it. A section whose parent is not in the list is a root. */
export function usageTree(u: KbUsage): { rows: UsageRowNode[]; unplaced: UsageEntry[] } {
  const ids = new Set(u.sections.map((s) => s.id));
  const kids = new Map<string | null, UsageSection[]>();
  for (const s of u.sections) {
    const p = s.parentId && ids.has(s.parentId) && s.parentId !== s.id ? s.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), s]);
  }
  const rows: UsageRowNode[] = [];
  const seen = new Set<string>();
  const walk = (p: string | null, depth: number): void => {
    for (const s of [...(kids.get(p) ?? [])].sort((a, b) => a.title.localeCompare(b.title))) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      rows.push({ section: s, depth, entries: u.entries.filter((e) => e.sectionId === s.id) });
      walk(s.id, depth + 1);
    }
  };
  walk(null, 0);
  return { rows, unplaced: u.entries.filter((e) => e.sectionId === null || !ids.has(e.sectionId)) };
}

export const neverReadText = (share: number): string => `${Math.round(share * 100)}%`;
/** A read time (epoch ms) or ledger date as "3d ago"; "never" / "none" when absent. */
export function usageWhen(v: number | string | null, none = "never"): string {
  if (v === null) return none;
  return kbRelativeTime(typeof v === "number" ? new Date(v).toISOString() : v);
}
