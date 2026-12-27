/**
 * Auto-fold of a Record that would pass its cap (work-wolfpack-9UtZoUZ). Pure and deterministic, no LLM. The oldest bullet lines
 * collapse into ONE `- Earlier: a; b; c <!-- src:ids -->` line at the top of the Record (first clause of each, deduped, trimmed to a
 * budget; the newest EARLIER_MAX_IDS src ids kept). The newest bullets stay verbatim. The dropped bullets are returned so the hub can
 * archive them before the write. Only hubd folds: the memory stand-in refuses with log_full.
 */
import { recordOverLimit } from "./work-writes.js";

export const EARLIER_PREFIX = "- Earlier: ";
/** Visible characters the Earlier line may use. */
export const EARLIER_BUDGET = 600;
/** Characters of one clause on the Earlier line (code points). */
export const CLAUSE_MAX = 70;
/** src ids the Earlier line keeps (the newest); the full ids live in the archive. */
export const EARLIER_MAX_IDS = 20;
/** Room left under the cap for what the append itself adds beyond its lines (a `### group` heading and blank lines). */
export const FOLD_MARGIN = 40;

const isBullet = (l: string): boolean => l.startsWith("- ");
const isEarlier = (l: string): boolean => l.startsWith(EARLIER_PREFIX);
const idsOf = (l: string): string[] => [...l.matchAll(/<!-- src:([^>]*?) -->/g)].flatMap((m) => m[1]!.split(","));

/** The clauses one line contributes: an Earlier line gives back its own clauses, any other line its first clause (split only on `.`, `;` or `:` followed by a space). */
function clausesOf(line: string): string[] {
  const text = line.replace(/<!--.*?-->/g, "").trim();
  if (isEarlier(text))
    return text
      .slice(EARLIER_PREFIX.length)
      .split("; ")
      .map((c) => c.trim())
      .filter(Boolean);
  const body = text.replace(/^- (?:\d\d:\d\d )?(?:\[[^\]]*\] )?/, "");
  const first = body
    .split(/(?<=[.;:])\s/)[0]!
    .replace(/[.;:]$/, "")
    .trim();
  const cps = [...first];
  return first ? [cps.length > CLAUSE_MAX ? `${cps.slice(0, CLAUSE_MAX - 1).join("")}\u2026` : first] : [];
}

function summarise(lines: string[]): string {
  const seen = new Set<string>();
  const clauses: string[] = [];
  for (const c of lines.flatMap(clausesOf))
    if (!seen.has(c)) {
      seen.add(c);
      clauses.push(c);
    }
  // Over budget: the oldest clauses go; their bullets are already in the archive.
  while (clauses.length > 1 && clauses.join("; ").length > EARLIER_BUDGET - EARLIER_PREFIX.length) clauses.shift();
  const ids = [...new Set(lines.flatMap(idsOf))].slice(-EARLIER_MAX_IDS);
  return `${EARLIER_PREFIX}${clauses.join("; ")}${ids.length ? ` <!-- src:${ids.join(",")} -->` : ""}`;
}

export interface FoldResult {
  /** The Record to append `fresh` to (equal to the input when nothing was folded). */
  record: string;
  /** The bullet lines folded away, oldest first: the caller archives exactly these before committing. */
  dropped: string[];
}

/** Fold the oldest bullets of `rec` until `rec` plus `fresh` fits `cap` (visible text and id bound). Unchanged when it fits, when `fresh` alone cannot fit, or when no bullets can make room. */
export function foldRecord(rec: string, fresh: string, cap: number): FoldResult {
  const limit = cap - FOLD_MARGIN;
  const fits = (r: string): boolean => !recordOverLimit(r ? `${r}\n${fresh}` : fresh, limit);
  const unchanged: FoldResult = { record: rec, dropped: [] };
  if (fits(rec) || recordOverLimit(fresh, limit)) return unchanged;
  const lines = rec.split("\n");
  const earlierAt = lines.findIndex(isEarlier);
  const bullets = lines.map((l, i) => (isBullet(l) && !isEarlier(l) ? i : -1)).filter((i) => i >= 0);
  for (let k = 1; k <= bullets.length; k++) {
    const drop = new Set(bullets.slice(0, k));
    const dropped = [...drop].map((i) => lines[i]!);
    const summary = summarise([...(earlierAt >= 0 ? [lines[earlierAt]!] : []), ...dropped]);
    const kept = lines.filter((_, i) => !drop.has(i) && i !== earlierAt);
    let top = 0;
    while (top < kept.length && (kept[top]!.trim() === "" || /^#{1,2} /.test(kept[top]!))) top++;
    const out = [...kept.slice(0, top), summary, ...kept.slice(top)].join("\n");
    if (fits(out)) return { record: out, dropped };
  }
  return unchanged;
}
