/**
 * Pure read side of the local kb-mirror (`<domainsRoot>/<domain>/{_digest.json,entries/<id>.md}`) behind the kb_map, kb_read
 * and kb_search tools. Only the domains passed in `visible` can be reached (the wolf's subscriptions; empty = every domain on disk).
 * Search is local term scoring over title, summary and body; it does not use the hub or embeddings.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export interface DigestSection { sectionId: string; title: string; summary: string; entryIds: string[]; children: DigestSection[] }
export interface EntryLine { id: string; title: string; summary: string }
export interface Digest { sections: DigestSection[] }

const SAFE = /^[A-Za-z0-9_.-]{1,96}$/;
const s = (v: unknown): string => (typeof v === "string" ? v : "");

function section(raw: unknown): DigestSection | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const sectionId = s(r.sectionId);
  if (!sectionId) return null;
  return {
    sectionId,
    title: s(r.title) || sectionId,
    summary: s(r.summary),
    entryIds: Array.isArray(r.entryIds) ? r.entryIds.filter((x): x is string => typeof x === "string") : [],
    children: Array.isArray(r.children) ? r.children.map(section).filter((x): x is DigestSection => x !== null) : [],
  };
}

/** The typed `_digest.json` of a domain; empty sections when missing or corrupt. */
export function loadDigest(domainDir: string): Digest {
  try {
    const d = JSON.parse(readFileSync(join(domainDir, "_digest.json"), "utf-8")) as { sections?: unknown };
    return { sections: Array.isArray(d.sections) ? d.sections.map(section).filter((x): x is DigestSection => x !== null) : [] };
  } catch {
    return { sections: [] };
  }
}

export class KbMirror {
  constructor(private readonly domainsRoot: string, private readonly subscribed: string[]) {}

  domains(): string[] {
    try {
      const on = readdirSync(this.domainsRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
      return (this.subscribed.length > 0 ? on.filter((d) => this.subscribed.includes(d)) : on).sort();
    } catch {
      return [];
    }
  }

  private dir(domain: string): string | undefined {
    return SAFE.test(domain) && this.domains().includes(domain) ? join(this.domainsRoot, domain) : undefined;
  }

  private entryIds(domain: string): string[] {
    try {
      return readdirSync(join(this.domainsRoot, domain, "entries")).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).sort();
    } catch {
      return [];
    }
  }

  private head(domain: string, id: string): EntryLine & { body: string } {
    let text = "";
    try { text = readFileSync(join(this.domainsRoot, domain, "entries", `${id}.md`), "utf-8"); } catch { /* unreadable */ }
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    const fm = m?.[1] ?? "";
    const body = m ? m[2]! : text;
    const field = (k: string) => {
      const l = new RegExp(`^${k}:\\s*(.*)$`, "m").exec(fm)?.[1]?.trim().replace(/^["']|["']$/g, "");
      return l && l !== ">" && l !== "|" ? l : "";
    };
    const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
    const summary = field("summary") || field("description") || (body.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#")) ?? "");
    return { id, title: field("title") || heading || id, summary: summary.slice(0, 200), body };
  }

  private tree(domain: string): DigestSection[] {
    const sections = loadDigest(join(this.domainsRoot, domain)).sections;
    const placed = new Set<string>();
    const walk = (l: DigestSection[]) => l.forEach((x) => { x.entryIds.forEach((e) => placed.add(e)); walk(x.children); });
    walk(sections);
    const unplaced = this.entryIds(domain).filter((e) => !placed.has(e));
    return unplaced.length ? [...sections, { sectionId: `sec-${domain}-unplaced`, title: "Unplaced", summary: "Entries not yet in a section.", entryIds: unplaced, children: [] }] : sections;
  }

  private count(x: DigestSection): number { return x.entryIds.length + x.children.reduce((n, c) => n + this.count(c), 0); }

  map(domain?: string, sectionId?: string): string {
    if (!domain) {
      const ds = this.domains();
      return ds.length ? ds.map((d) => `${d} (${this.entryIds(d).length} entries)`).join("\n") : "No knowledge domains are available.";
    }
    if (!this.dir(domain)) return `Unknown domain "${domain}". Available: ${this.domains().join(", ") || "none"}.`;
    const top = this.tree(domain);
    if (!sectionId) {
      return top.map((x) => `${x.sectionId} | ${x.title} | ${x.summary} | ${this.count(x)} entries${x.children.length ? ` | children: ${x.children.map((c) => c.sectionId).join(", ")}` : ""}`).join("\n") || `${domain} has no sections.`;
    }
    const find = (l: DigestSection[]): DigestSection | undefined => { for (const x of l) { if (x.sectionId === sectionId) return x; const f = find(x.children); if (f) return f; } return undefined; };
    const sec = find(top);
    if (!sec) return `Section "${sectionId}" not found in ${domain}.`;
    const lines = [`${sec.sectionId} | ${sec.title} | ${sec.summary}`];
    for (const c of sec.children) lines.push(`section ${c.sectionId} | ${c.title} | ${c.summary} | ${this.count(c)} entries`);
    for (const id of sec.entryIds) { const h = this.head(domain, id); lines.push(`entry ${h.id} | ${h.title} | ${h.summary}`); }
    return lines.join("\n");
  }

  /** The entry markdown, or undefined when the id is malformed, its domain is not visible or the file is missing. */
  read(id: string): string | undefined {
    const m = /^kb-([A-Za-z0-9_.-]+?)-([A-Za-z0-9_.]+)$/.exec(id);
    if (!m || !SAFE.test(id)) return undefined;
    const domain = this.domains().find((d) => id.startsWith(`kb-${d}-`));
    if (!domain) return undefined;
    const file = join(this.domainsRoot, domain, "entries", `${id}.md`);
    return existsSync(file) ? readFileSync(file, "utf-8") : undefined;
  }

  search(query: string, domain?: string, limit = 10): EntryLine[] {
    const terms = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1);
    if (!terms.length) return [];
    const ds = domain ? this.domains().filter((d) => d === domain) : this.domains();
    const hits: Array<EntryLine & { score: number }> = [];
    for (const d of ds) {
      for (const id of this.entryIds(d)) {
        const h = this.head(d, id);
        const title = h.title.toLowerCase(), summary = h.summary.toLowerCase(), body = h.body.toLowerCase();
        let score = 0;
        for (const t of terms) score += (title.includes(t) ? 5 : 0) + (summary.includes(t) ? 3 : 0) + (body.includes(t) ? 1 : 0);
        if (score > 0) hits.push({ id, title: h.title, summary: h.summary, score });
      }
    }
    return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, Math.max(1, limit)).map(({ id, title, summary }) => ({ id, title, summary }));
  }
}
