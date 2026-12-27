/**
 * "Key entries" for the kb_access block: a few entry titles per domain so a wolf can tell that, say, a deploy
 * procedure exists. Deterministic, no LLM. Signal (no read counts exist locally): process, reference, policy
 * kinds, then anchored entries (initiative anchors, low value), then the rest; within a tier ordered by id, never by `updated`, so a touched entry cannot reorder the list (the prompt block must stay stable). Capped by count and by characters.
 */
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

const KEY_ENTRIES_MAX = 15;
const KEY_ENTRIES_CHARS = 1500;
const TITLE_MAX = 100;
const HEAD_BYTES = 4096;

const KIND_RANK: Record<string, number> = { process: 0, reference: 1, policy: 2 };
const ANCHORED_RANK = 3;
const JUNK_TITLE = /^work [a-z]+ [A-Za-z0-9]{6,}$/i;
const SKIPPED_KINDS = new Set(["changelog", "incident"]);

interface Candidate {
  id: string;
  title: string;
  rank: number;
}

/** Top-level single-line `key: value` fields of the leading frontmatter; nested (indented) keys never match. */
function topLevel(fm: string, k: string): string {
  return new RegExp(`^${k}[ \\t]*:[ \\t]*(.+?)[ \\t]*$`, "m").exec(fm)?.[1] ?? "";
}

function unquote(v: string): string {
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(["\\])/g, "$1");
  return v;
}

function parseCandidate(file: string, text: string): Candidate | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const fm = m[1];
  const raw = topLevel(fm, "title");
  if (!raw || /^[>|][+-]?\d*$/.test(raw)) return null; // missing or block-scalar title
  const title = unquote(raw).trim();
  if (!title || JUNK_TITLE.test(title)) return null;
  const id = unquote(topLevel(fm, "id")) || file.replace(/\.md$/, "");
  const kind = unquote(topLevel(fm, "kind") || topLevel(fm, "type")).toLowerCase();
  const status = unquote(topLevel(fm, "status")).toLowerCase();
  if (SKIPPED_KINDS.has(kind) || (status && status !== "live")) return null;
  const rank = KIND_RANK[kind] ?? (topLevel(fm, "anchor") ? ANCHORED_RANK : 4);
  return { id, title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title, rank };
}

function readHead(path: string): string {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    return buf.toString("utf-8", 0, readSync(fd, buf, 0, HEAD_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

function scan(entriesDir: string): Candidate[] {
  const cands: Candidate[] = [];
  for (const f of readdirSync(entriesDir).filter((x) => x.endsWith(".md"))) {
    try {
      const c = parseCandidate(f, readHead(join(entriesDir, f)));
      if (c) cands.push(c);
    } catch {
      /* unreadable entry */
    }
  }
  return cands.sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
}

// Per process: the sorted candidates of a dir, valid while (entry count, dir mtime) match. wolfd renders per request.
const scanCache = new Map<string, { sig: string; cands: Candidate[] }>();

/** Lines `- title (id)` for one domain's entries dir; [] when unreadable. Total length stays within `budget`. */
export function keyEntryLines(entriesDir: string, budget = KEY_ENTRIES_CHARS, max = KEY_ENTRIES_MAX): string[] {
  let cands: Candidate[];
  try {
    const sig = `${readdirSync(entriesDir).length}:${statSync(entriesDir).mtimeMs}`;
    const hit = scanCache.get(entriesDir);
    if (hit?.sig === sig) cands = hit.cands;
    else {
      cands = scan(entriesDir);
      scanCache.set(entriesDir, { sig, cands });
    }
  } catch {
    return [];
  }
  const out: string[] = [];
  let used = 0;
  for (const c of cands) {
    if (out.length >= max) break;
    const line = `- ${c.title} (${c.id})`;
    if (used + line.length + 1 > budget) continue;
    out.push(line);
    used += line.length + 1;
  }
  return out;
}
