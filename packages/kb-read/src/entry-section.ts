/**
 * Where did a curated entry land? Cheap, best-effort lookup for sweep_item: find the entry file under the hub KB's domains,
 * read the frontmatter `section:` line, and name it from the section tree snapshot. Never throws; undefined when unresolvable.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { readSections, readSectionIndex, readSectionsShared } from "@wolfpack/kb-store/store";
import type { KbRoots } from "@wolfpack/kb-store/shared";

export interface EntrySection {
  domain: string;
  section?: string;
  /** Section ids from the top of the tree down to `section`. */
  sectionPath?: string[];
  sectionTitle?: string;
  /** The same chain with titles (top first). */
  chain?: Array<{ id: string; title: string }>;
}

const SAFE_ID = /^[A-Za-z0-9_.-]{1,128}$/;

export function resolveEntrySection(roots: KbRoots, entryId: string): EntrySection | undefined {
  try {
    if (!SAFE_ID.test(entryId)) return undefined;
    const domainsDir = join(roots.kbBase, "domains");
    for (const domain of readdirSync(domainsDir)) {
      const file = join(domainsDir, domain, "entries", `${entryId}.md`);
      if (!existsSync(file)) continue;
      const raw = readFileSync(file, "utf8");
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw.replace(/^\uFEFF/, ""));
      // _sections.json lists the entry; the `section:` line is the fallback for an entry no tree lists yet
      const section =
        readSectionIndex(roots).get(entryId) ?? (fm ? (/^section:[ \t]*([^\r\n]*?)[ \t\r]*$/m.exec(fm[1]!)?.[1] ?? "").replace(/^(["'])(.*)\1$/, "$2") : "");
      if (!section) return { domain };
      let sectionTitle: string | undefined;
      let sectionPath: string[] | undefined;
      let titled: Array<{ id: string; title: string }> | undefined;
      try {
        const all = readSections(roots);
        const byId = new Map(all.map((s) => [String(s.id), s]));
        const t = byId.get(section)?.title;
        if (typeof t === "string" && t) sectionTitle = t;
        const chain: string[] = [];
        const tchain: Array<{ id: string; title: string }> = [];
        for (
          let cur = byId.get(section);
          cur && chain.length < 12 && !chain.includes(String(cur.id));
          cur = cur.parent ? byId.get(String(cur.parent)) : undefined
        ) {
          chain.unshift(String(cur.id));
          tchain.unshift({ id: String(cur.id), title: typeof cur.title === "string" && cur.title ? cur.title : String(cur.id) });
        }
        if (chain.length) {
          sectionPath = chain;
          titled = tchain;
        }
      } catch {
        /* the name and chain are optional */
      }
      return { domain, section, ...(sectionPath ? { sectionPath } : {}), ...(sectionTitle ? { sectionTitle } : {}), ...(titled ? { chain: titled } : {}) };
    }
  } catch {
    /* best effort */
  }
  return undefined;
}

/** Per-request section tree view: the (mtime-cached) snapshot read once, shared by every lookup of the request. */
export interface SectionTree {
  index: Map<string, string>;
  byId: Map<string, { id: unknown; title?: unknown; parent?: unknown }>;
}
export function loadSectionTree(roots: KbRoots): SectionTree {
  const all = readSectionsShared(roots);
  return { index: readSectionIndex(roots), byId: new Map(all.map((s) => [String(s.id), s])) };
}

/** Async twin for the hub request path: the domain is known (no directory scan), one async read of the entry, tree shared via `tree`. */
export async function resolveEntrySectionAsync(roots: KbRoots, entryId: string, domain: string, tree: SectionTree): Promise<EntrySection | undefined> {
  if (!SAFE_ID.test(entryId)) return undefined;
  try {
    const raw = await readFile(join(roots.kbBase, "domains", domain, "entries", `${entryId}.md`), "utf8");
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw.replace(/^\uFEFF/, ""));
    const section = tree.index.get(entryId) ?? (fm ? (/^section:[ \t]*([^\r\n]*?)[ \t\r]*$/m.exec(fm[1]!)?.[1] ?? "").replace(/^(["'])(.*)\1$/, "$2") : "");
    if (!section) return { domain };
    const chain: Array<{ id: string; title: string }> = [];
    for (
      let cur = tree.byId.get(section);
      cur && chain.length < 12 && !chain.some((c) => c.id === String(cur!.id));
      cur = cur.parent ? tree.byId.get(String(cur.parent)) : undefined
    )
      chain.unshift({ id: String(cur.id), title: typeof cur.title === "string" && cur.title ? cur.title : String(cur.id) });
    const t = tree.byId.get(section)?.title;
    return {
      domain,
      section,
      ...(chain.length ? { sectionPath: chain.map((c) => c.id), chain } : {}),
      ...(typeof t === "string" && t ? { sectionTitle: t } : {}),
    };
  } catch {
    return undefined;
  }
}
