/**
 * Pure read side of the local kb-mirror (`<domainsRoot>/<domain>/{_digest.json,entries/<id>.md}`) behind the kb_map, kb_read
 * and kb_search tools. Only the domains passed in `visible` can be reached (the wolf's subscriptions; empty = every domain on disk).
 * Search is local word scoring over title, summary and body (mirror-rank.ts); it does not use the hub or embeddings.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { isSafeKbId } from "@wolfpack/kb-core";
import { flattenSections, resolveSection, sectionEntryIds, sectionTitles, tidy } from "./mirror-sections.js";
import { addPassages, passageLine } from "./mirror-passage.js";
import { buildRankIndex, rank, type RankDoc, type RankIndex } from "./mirror-rank.js";

/**
 * KB_BASE is the mirror BASE (entries live under `<base>/domains/<domain>`). Returns the domains root KbMirror reads.
 * A value already ending in `/domains` is kept, for tolerance (edge case: a base that is itself a dir named "domains"
 * is misread as the domains root). An empty base returns "" (never a relative "domains").
 */
export function kbDomainsRoot(kbBase: string): string {
  const b = kbBase.replace(/[\\/]+$/, "");
  if (!b) return "";
  return basename(b) === "domains" ? b : join(b, "domains");
}

export interface DigestSection {
  sectionId: string;
  title: string;
  summary: string;
  entryIds: string[];
  children: DigestSection[];
}
export interface EntryLine {
  id: string;
  title: string;
  summary: string;
  section?: string;
  outside?: boolean;
  passage?: string;
}

const OUTSIDE_FACTOR = 1.5;
const OUTSIDE_LIMIT = 3;

/** kb_search result text: an optional note, then one `id | title | summary | section` line per hit and its passage. The ONLY formatter; parseKbSearchHits reads it back. */
export function formatKbSearchLines(r: readonly EntryLine[], note?: string): string {
  const lines = note ? [note] : [];
  r.forEach((e, i) => {
    if (e.outside && !r[i - 1]?.outside) lines.push("Outside that section:");
    lines.push([e.id, e.title, e.summary, ...(e.section ? [e.section] : [])].join(" | "));
    if (e.passage) lines.push(passageLine(e.passage));
  });
  return lines.join("\n") || "No matching entries.";
}

/** Entry ids of a kb_search result text (the inverse of formatKbSearchLines for ids): the first field of each line that starts with a safe `kb-` id. */
export function parseKbSearchHits(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const id = /^(kb-[A-Za-z0-9_.-]{1,93}) \| /.exec(line)?.[1];
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}
export interface Digest {
  sections: DigestSection[];
}

export { isSafeKbId };
/** The one normalisation applied to a model-supplied id before checking or looking it up. */
export function normalizeKbId(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}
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

/** The typed `_digest.json` of a domain; `ok: false` (empty sections) when missing or corrupt. */
export async function loadDigest(domainDir: string): Promise<Digest & { ok: boolean }> {
  try {
    const d = JSON.parse(await readFile(join(domainDir, "_digest.json"), "utf-8")) as { sections?: unknown };
    if (!Array.isArray(d.sections)) return { sections: [], ok: false };
    return { sections: d.sections.map(section).filter((x): x is DigestSection => x !== null), ok: true };
  } catch {
    return { sections: [], ok: false };
  }
}

const mtime = async (p: string): Promise<number> => {
  try {
    return (await stat(p)).mtimeMs;
  } catch {
    return -1;
  }
};

interface DomainCache {
  key: string;
  sections: DigestSection[];
  digestOk: boolean;
  ids: string[];
  heads: Map<string, RankDoc>;
  titles: Map<string, string>;
}

function parseHead(id: string, text: string): RankDoc {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const fm = m?.[1] ?? "";
  const body = m ? m[2]! : text;
  const field = (k: string) => {
    const l = new RegExp(`^${k}:\\s*(.*)$`, "m")
      .exec(fm)?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "");
    return l && l !== ">" && l !== "|" ? l : "";
  };
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const summary = (
    field("summary") ||
    field("description") ||
    (body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) ??
      "")
  ).slice(0, 200);
  const title = field("title") || heading || id;
  return { id, title, summary, body };
}

export class KbMirror {
  private cache = new Map<string, DomainCache>();
  private listed?: { key: number; at: number; names: string[] };
  private indexes = new Map<string, { key: string; index: RankIndex }>();

  /** `subscribed` empty = every domain on disk. This equals renderKbAccess (packages/memory/src/prompt-context.ts), the single rule for what a wolf may see; keep them in step. */
  constructor(
    private readonly domainsRoot: string,
    private readonly subscribed: string[],
  ) {}

  /** Domains on disk (before the subscription filter), listed with a short cache. */
  private async onDisk(): Promise<string[]> {
    await this.domains();
    return this.listed?.names ?? [];
  }

  /** Why a read/search came back empty: no mirror (root missing or without domains), the domain is not subscribed, or the entry is simply absent from a present mirror. */
  async missReason(rawId = ""): Promise<{ kind: "no-mirror" | "not-subscribed" | "not-found"; message: string }> {
    const disk = await this.onDisk();
    if (!disk.length) {
      return { kind: "no-mirror", message: `No KB mirror on this machine: the KB domains root ${this.domainsRoot} is missing or has no domains.` };
    }
    const id = normalizeKbId(rawId);
    const hidden = disk.filter((d) => id.startsWith(`kb-${d}-`) && this.subscribed.length > 0 && !this.subscribed.includes(d));
    if (hidden.length && !(await this.domains()).some((d) => id.startsWith(`kb-${d}-`))) {
      return { kind: "not-subscribed", message: `Domain "${hidden[0]}" is not one of your subscribed domains (${this.subscribed.join(", ")}).` };
    }
    return { kind: "not-found", message: `Entry "${id}" not found in the KB mirror.` };
  }

  /** The subscribed domain of an id `kb-<domain>-<id>` (domain = everything between `kb-` and the last `-`, matched exactly), or undefined: also when there is no subscription list. */
  domainOf(rawId: string): string | undefined {
    const id = normalizeKbId(rawId);
    if (!isSafeKbId(id) || !/^kb-[A-Za-z0-9_.-]+-[A-Za-z0-9_.]+$/.test(id)) return undefined;
    const d = id.slice(3, id.lastIndexOf("-"));
    return this.subscribed.includes(d) ? d : undefined;
  }

  async domains(): Promise<string[]> {
    const key = await mtime(this.domainsRoot);
    if (!this.listed || this.listed.key !== key || Date.now() - this.listed.at > 5000) {
      let names: string[] = [];
      try {
        names = (await readdir(this.domainsRoot, { withFileTypes: true }))
          .filter((d) => d.isDirectory() && !d.name.startsWith("."))
          .map((d) => d.name)
          .sort();
      } catch {
        /* no mirror */
      }
      this.listed = { key, at: Date.now(), names };
    }
    const on = this.listed.names;
    return this.subscribed.length > 0 ? on.filter((d) => this.subscribed.includes(d)) : on;
  }

  private async dir(domain: string): Promise<string | undefined> {
    return isSafeKbId(domain) && (await this.domains()).includes(domain) ? join(this.domainsRoot, domain) : undefined;
  }

  /** Per-domain cache of digest, entry heads and search text; rebuilt when _digest.json or the entries dir mtime changes. */
  private async load(domain: string): Promise<DomainCache> {
    const root = join(this.domainsRoot, domain);
    const key = `${await mtime(join(root, "_digest.json"))}:${await mtime(join(root, "entries"))}`;
    const hit = this.cache.get(domain);
    if (hit && hit.key === key) return hit;
    const digest = await loadDigest(root);
    let ids: string[] = [];
    try {
      ids = (await readdir(join(root, "entries")))
        .filter((f) => f.endsWith(".md"))
        .map((f) => f.slice(0, -3))
        .sort();
    } catch {
      /* none */
    }
    const heads = new Map<string, RankDoc>();
    for (let i = 0; i < ids.length; i += 32) {
      await Promise.all(
        ids.slice(i, i + 32).map(async (id) => {
          let text = "";
          try {
            text = await readFile(join(root, "entries", `${id}.md`), "utf-8");
          } catch {
            /* unreadable */
          }
          heads.set(id, parseHead(id, text));
        }),
      );
    }
    const c: DomainCache = { key, sections: digest.sections, digestOk: digest.ok, ids, heads, titles: new Map() };
    c.titles = sectionTitles(this.tree(c, domain));
    this.cache.set(domain, c);
    return c;
  }

  private indexOf(domain: string, c: DomainCache): RankIndex {
    const hit = this.indexes.get(domain);
    if (hit?.key === c.key) return hit.index;
    const index = buildRankIndex(
      c.ids.map((id) => c.heads.get(id)!),
      hit?.index,
    );
    this.indexes.set(domain, { key: c.key, index });
    return index;
  }

  private tree(c: DomainCache, domain: string): DigestSection[] {
    const placed = new Set<string>();
    const walk = (l: DigestSection[]) =>
      l.forEach((x) => {
        x.entryIds.forEach((e) => placed.add(e));
        walk(x.children);
      });
    walk(c.sections);
    const unplaced = c.ids.filter((e) => !placed.has(e));
    return unplaced.length
      ? [...c.sections, { sectionId: `sec-${domain}-unplaced`, title: "Unplaced", summary: "Entries not yet in a section.", entryIds: unplaced, children: [] }]
      : c.sections;
  }

  private count(x: DigestSection): number {
    return x.entryIds.length + x.children.reduce((n, c) => n + this.count(c), 0);
  }

  async map(domain?: string, sectionId?: string): Promise<string> {
    const ds = await this.domains();
    if (!domain) {
      if (!ds.length) return (await this.missReason()).message;
      const rows: string[] = [];
      for (const d of ds) rows.push(`${d} (${(await this.load(d)).ids.length} entries)`);
      return rows.join("\n");
    }
    if (!(await this.dir(domain))) {
      const why = await this.missReason(`kb-${domain}-x`);
      if (why.kind !== "not-found") return why.message;
    }
    if (!(await this.dir(domain))) return `Unknown domain "${domain}". Available: ${ds.join(", ") || "none"}.`;
    const c = await this.load(domain);
    const top = this.tree(c, domain);
    const note = c.digestOk ? "" : `(The digest of ${domain} is missing or unreadable; showing entries without sections.)\n`;
    if (!sectionId) {
      return (
        note +
        (top
          .map(
            (x) =>
              `${x.sectionId} | ${x.title} | ${x.summary} | ${this.count(x)} entries${x.children.length ? ` | children: ${x.children.map((k) => k.sectionId).join(", ")}` : ""}`,
          )
          .join("\n") || `${domain} has no sections.`)
      );
    }
    const find = (l: DigestSection[]): DigestSection | undefined => {
      for (const x of l) {
        if (x.sectionId === sectionId) return x;
        const f = find(x.children);
        if (f) return f;
      }
      return undefined;
    };
    const sec = find(top);
    if (!sec) return `Section "${sectionId}" not found in ${domain}.`;
    const lines = [`${sec.sectionId} | ${sec.title} | ${sec.summary}`];
    for (const k of sec.children) lines.push(`section ${k.sectionId} | ${k.title} | ${k.summary} | ${this.count(k)} entries`);
    for (const id of sec.entryIds) {
      const h = c.heads.get(id);
      if (h) lines.push(`entry ${h.id} | ${h.title} | ${h.summary}`);
    }
    return lines.join("\n");
  }

  /** The entry markdown, or undefined when the id is malformed, its domain is not visible or the file is missing. The longest visible domain prefix that has the entry wins (domains `a` and `a-b`). */
  async read(rawId: string): Promise<string | undefined> {
    const id = normalizeKbId(rawId);
    if (!isSafeKbId(id) || !/^kb-[A-Za-z0-9_.-]+-[A-Za-z0-9_.]+$/.test(id)) return undefined;
    const candidates = (await this.domains()).filter((d) => id.startsWith(`kb-${d}-`) && id.length > d.length + 4).sort((a, b) => b.length - a.length);
    for (const d of candidates) {
      try {
        return await readFile(join(this.domainsRoot, d, "entries", `${id}.md`), "utf-8");
      } catch {
        /* try the next prefix */
      }
    }
    return undefined;
  }

  private line(c: DomainCache, { id, title, summary, body }: RankDoc): { line: EntryLine; body: string } {
    return { line: { id, title, summary, section: c.titles.get(id) }, body };
  }

  private async loadSearched(domain?: string): Promise<Array<{ name: string; c: DomainCache; index: RankIndex }>> {
    const out = [];
    for (const name of (await this.domains()).filter((d) => !domain || d === domain)) {
      const c = await this.load(name);
      out.push({ name, c, index: this.indexOf(name, c) });
    }
    return out;
  }

  async search(query: string, domain?: string, limit = 10): Promise<EntryLine[]> {
    const searched = await this.loadSearched(domain);
    const owner = new Map(searched.flatMap((d) => d.c.ids.map((id) => [id, d.c] as const)));
    const { inside, marks } = rank(
      query,
      searched.map((d) => d.index),
    );
    return addPassages(
      inside.slice(0, Math.max(1, limit)).map(({ doc }) => this.line(owner.get(doc.id)!, doc)),
      marks,
    );
  }

  async searchSection(query: string, section: string, domain?: string, limit = 10): Promise<{ note?: string; hits: EntryLine[] }> {
    const searched = await this.loadSearched(domain);
    const refs = searched.flatMap((d) => flattenSections(d.name, this.tree(d.c, d.name)));
    if (!refs.length) return { hits: [] };
    const { found, note } = resolveSection(section, refs);
    if (!found) return { note, hits: [] };
    const { c, index } = searched.find((d) => d.name === found.domain)!;
    const ids = sectionEntryIds(found.sec);
    const { inside, outside, marks } = rank(query, [index], (d) => ids.has(d.id));
    const floor = inside.length ? OUTSIDE_FACTOR * inside[0]!.score : 0;
    const hits = [
      ...inside.slice(0, Math.max(1, limit)).map(({ doc }) => this.line(c, doc)),
      ...outside
        .filter((h) => !inside.length || (h.above && h.score >= floor))
        .slice(0, OUTSIDE_LIMIT)
        .map(({ doc }) => {
          const { line, body } = this.line(c, doc);
          return { line: { ...line, outside: true }, body };
        }),
    ];
    const none = inside.length ? undefined : `No matching entries in section "${tidy(found.sec.title)}".`;
    return { note: [note, none].filter(Boolean).join("\n") || undefined, hits: addPassages(hits, marks) };
  }
}
