/**
 * Startup digest refresh (work-wolfpack-tykEfqy). A domain's `_digest.json` can outlive the section or entry it lists (a delete or a
 * section removal that did not re-render it); the console graph then shows a stray node. For each domain, when the digest names a
 * section the hub no longer has, an entry whose file is gone, or an entry now listed (_sections.json) outside the node it sits in, the digest is re-rendered. The check is a JSON read plus one
 * directory listing per domain; the render runs on the KB writer queue. Domains are handled one at a time with a yield between them,
 * so a 1-CPU box keeps serving. The caller starts it after listen and does not await it.
 */
import { renderDomainDigest, readSections, readSectionIndex, listDomains } from "@wolfpack/kb-curate/librarian";
import { domainDigest, entriesDir, type KbRoots } from "@wolfpack/kb-store/shared";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";

const realFiles = createSyncFilePort();

type DigestNode = { sectionId?: unknown; entryIds?: unknown; children?: unknown };

function isStale(roots: KbRoots, domain: string, sectionIds: Set<string>, parentOf: Map<string, string>, files: SyncFilePort): boolean {
  const file = domainDigest(roots, domain);
  if (!files.exists(file)) return false; // nothing stale to clear; the sweep renders a first digest
  let doc: { sections?: unknown };
  try {
    doc = JSON.parse(files.read(file) ?? "");
  } catch {
    return false;
  } // unreadable: leave it to the sweep's hash-guarded render
  const dir = entriesDir(roots, domain);
  const onDisk = new Set(files.exists(dir) ? files.list(dir).map((f) => f.replace(/\.md$/, "")) : []);
  const listed = readSectionIndex(roots); // entry -> section from _sections.json: cached, no per-entry reads
  // A digest node may hold entries of a pruned sub-section (they roll up), so the entry's real section must be the node or below it.
  const under = (sec: string, top: string): boolean => {
    for (let s: string | undefined = sec, i = 0; s && i < 64; s = parentOf.get(s), i++) if (s === top) return true;
    return false;
  };
  const walk = (nodes: unknown): boolean => {
    if (!Array.isArray(nodes)) return false;
    for (const n of nodes as DigestNode[]) {
      if (typeof n.sectionId === "string" && !sectionIds.has(n.sectionId) && n.sectionId !== `sec-${domain}-unplaced`) return true; // the unplaced bucket is a digest-only node
      if (Array.isArray(n.entryIds) && n.entryIds.some((id) => typeof id === "string" && !onDisk.has(id))) return true;
      if (
        typeof n.sectionId === "string" &&
        !n.sectionId.startsWith(`sec-${domain}-unplaced`) &&
        n.sectionId !== `sec-${domain}-other` &&
        Array.isArray(n.entryIds) &&
        n.entryIds.some((id) => {
          const now = typeof id === "string" ? listed.get(id) : undefined;
          return now !== undefined && !under(now, n.sectionId as string);
        })
      )
        return true; // moved between sections that both still exist
      if (walk(n.children)) return true;
    }
    return false;
  };
  return walk(doc.sections);
}

/** Re-render the stale digests; resolves to how many were re-rendered. `exclusive` is the KB writer queue (the render writes the KB). */
export async function refreshStaleDigests(roots: KbRoots, exclusive: (fn: () => void) => Promise<unknown>, files: SyncFilePort = realFiles): Promise<number> {
  let n = 0;
  for (const domain of listDomains(roots.kbBase)) {
    await new Promise<void>((r) => setImmediate(r)); // yield between domains
    try {
      // Sections are read per domain, outside the writer queue. A commit between this staleness check and the render only causes a
      // harmless redundant render: renderDomainDigest is hash-guarded and writes nothing when the digest is already current.
      const all = readSections(roots);
      const sectionIds = new Set<string>(all.map((s) => String(s.id)));
      const parentOf = new Map<string, string>(all.filter((s) => s.parent).map((s) => [String(s.id), String(s.parent)]));
      if (!isStale(roots, domain, sectionIds, parentOf, files)) continue;
      let ran = false;
      const t0 = Date.now();
      await exclusive(() => {
        ran = true;
        renderDomainDigest(roots, domain);
      }); // may resolve without running when the hub is closing
      if (!ran) continue;
      n++;
      console.log(`hubd: re-rendered the stale digest of ${domain} in ${Date.now() - t0}ms`);
    } catch (e) {
      console.error(`hubd: refreshing the stale digest of ${domain} failed:`, e);
    }
  }
  return n;
}
