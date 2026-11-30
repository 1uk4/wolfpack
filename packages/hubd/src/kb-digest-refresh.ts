/**
 * Startup digest refresh (work-wolfpack-tykEfqy). A domain's `_digest.json` can outlive the section or entry it lists (a delete or a
 * section removal that did not re-render it); the console graph then shows a stray node. For each domain, when the digest names a
 * section the hub no longer has, or an entry whose file is gone, the digest is re-rendered. The check is a JSON read plus one
 * directory listing per domain; the render runs on the KB writer queue. Domains are handled one at a time with a yield between them,
 * so a 1-CPU box keeps serving. The caller starts it after listen and does not await it.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { renderDomainDigest, readSections, listDomains } from "@wolfpack/kb/librarian";
import { domainDigest, entriesDir, type KbRoots } from "@wolfpack/kb/shared";

type DigestNode = { sectionId?: unknown; entryIds?: unknown; children?: unknown };

function isStale(roots: KbRoots, domain: string, sectionIds: Set<string>): boolean {
  const file = domainDigest(roots, domain);
  if (!existsSync(file)) return false; // nothing stale to clear; the sweep renders a first digest
  let doc: { sections?: unknown };
  try { doc = JSON.parse(readFileSync(file, "utf-8")); } catch { return false; } // unreadable: leave it to the sweep's hash-guarded render
  const dir = entriesDir(roots, domain);
  const files = new Set(existsSync(dir) ? readdirSync(dir).map((f) => f.replace(/\.md$/, "")) : []);
  const walk = (nodes: unknown): boolean => {
    if (!Array.isArray(nodes)) return false;
    for (const n of nodes as DigestNode[]) {
      if (typeof n.sectionId === "string" && !sectionIds.has(n.sectionId) && n.sectionId !== `sec-${domain}-unplaced`) return true; // the unplaced bucket is a digest-only node
      if (Array.isArray(n.entryIds) && n.entryIds.some((id) => typeof id === "string" && !files.has(id))) return true;
      if (walk(n.children)) return true;
    }
    return false;
  };
  return walk(doc.sections);
}

/** Re-render the stale digests; resolves to how many were re-rendered. `exclusive` is the KB writer queue (the render writes the KB). */
export async function refreshStaleDigests(roots: KbRoots, exclusive: (fn: () => void) => Promise<unknown>): Promise<number> {
  let n = 0;
  for (const domain of listDomains(roots.kbBase)) {
    await new Promise<void>((r) => setImmediate(r)); // yield between domains
    try {
      // Sections are read per domain, outside the writer queue. A commit between this staleness check and the render only causes a
      // harmless redundant render: renderDomainDigest is hash-guarded and writes nothing when the digest is already current.
      const sectionIds = new Set(readSections(roots).map((s) => s.id));
      if (!isStale(roots, domain, sectionIds)) continue;
      let ran = false;
      const t0 = Date.now();
      await exclusive(() => { ran = true; renderDomainDigest(roots, domain); }); // may resolve without running when the hub is closing
      if (!ran) continue;
      n++;
      console.log(`hubd: re-rendered the stale digest of ${domain} in ${Date.now() - t0}ms`);
    } catch (e) {
      console.error(`hubd: refreshing the stale digest of ${domain} failed:`, e);
    }
  }
  return n;
}
