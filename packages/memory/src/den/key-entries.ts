/**
 * "Key entries" for the kb_access block: a few entry titles per domain so a wolf can tell that, say, a deploy
 * procedure exists. Deterministic, no LLM. Signal (no read counts exist locally): process, reference, policy
 * kinds, then anchored entries (initiative anchors, low value), then other kinds by newest `updated`; ties by id. Capped by count and by characters.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const KEY_ENTRIES_MAX = 15;
const KEY_ENTRIES_CHARS = 1500;

const KIND_RANK: Record<string, number> = { process: 0, reference: 1, policy: 2 };
const ANCHORED_RANK = 3;
const JUNK_TITLE = /^work [a-z]+ [A-Za-z0-9]{6,}$/i;
const SKIPPED_KINDS = new Set(["changelog", "incident"]);

interface Candidate {
  id: string;
  title: string;
  rank: number;
  updated: string;
}

function parseCandidate(file: string, text: string): Candidate | null {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) return null;
  const field = (k: string) => new RegExp(`^\\s*${k}:\\s*(.+)$`, "m").exec(m[1])?.[1].trim() ?? "";
  const unquote = (v: string) => (/^(["']).*\1$/.test(v) ? v.slice(1, -1).replace(/\\(["'\\])/g, "$1") : v);
  const title = unquote(field("title"));
  if (!title || JUNK_TITLE.test(title)) return null;
  const id = unquote(field("id")) || file.replace(/\.md$/, "");
  const kind = unquote(field("kind") || field("type")).toLowerCase();
  const status = unquote(field("status")).toLowerCase();
  if (SKIPPED_KINDS.has(kind) || (status && status !== "live")) return null;
  const rank = KIND_RANK[kind] ?? (field("anchor") ? ANCHORED_RANK : 4);
  return { id, title, rank, updated: unquote(field("updated")) };
}

/** Lines `- title (id)` for one domain's entries dir; [] when unreadable. Total length stays within `budget`. */
export function keyEntryLines(entriesDir: string, budget = KEY_ENTRIES_CHARS, max = KEY_ENTRIES_MAX): string[] {
  let files: string[];
  try {
    files = readdirSync(entriesDir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  const cands: Candidate[] = [];
  for (const f of files) {
    try {
      const c = parseCandidate(f, readFileSync(join(entriesDir, f), "utf-8"));
      if (c) cands.push(c);
    } catch {
      /* unreadable entry */
    }
  }
  cands.sort((a, b) => a.rank - b.rank || b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
  const out: string[] = [];
  let used = 0;
  for (const c of cands.slice(0, max)) {
    const line = `- ${c.title} (${c.id})`;
    if (used + line.length + 1 > budget) break;
    out.push(line);
    used += line.length + 1;
  }
  return out;
}
