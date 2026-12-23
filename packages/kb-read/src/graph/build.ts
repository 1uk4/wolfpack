/**
 * The KB graph builder: pure files -> JSON. Ported from the agent dashboard's `buildDomainDataset`, reading
 * the declared workspaces (hubd's pack.yaml, or a wolf's `workspaces.json`), each domain's `_digest.json` (section tree), entry frontmatter and work item frontmatter.
 * Never writes. Positions are not computed here.
 */
import { join } from "node:path";
import { readDomainRegistry, type DomainRegistryEntry } from "@wolfpack/kb-core/domain-registry";
import { isSafeSegment } from "@wolfpack/kb-core/safe-path";
import type { KbRoots } from "@wolfpack/kb-core/paths";
import { readDigestSections, readMarkdownDir, warmMarkdownDir, str, strList, type DigestSection } from "./read.js";
import { listDomainDirNames } from "@wolfpack/kb-store/store";
import { KB_NODE_DEPTH, type KbGraph, type KbGraphDomain, type KbGraphEdge, type KbGraphLayers, type KbGraphNode } from "./types.js";
import { kindOfRole, stageNameOfPhase } from "@wolfpack/kb-core/work";

/** A den topic as the builder needs it (the caller reads the den; kb does not depend on the memory package). */
export interface KbDenTopic {
  id: string;
  title: string;
  summary: string;
  updated: string;
  related: string[];
  promotable: boolean;
}

export interface BuildKbGraphOptions {
  /** Only this domain. Unknown or unsafe: throws `UnknownDomainError`. */
  domain?: string;
  /** Restrict the graph to these domains (a reader's grants): others are neither built nor listed in `domains`. Unset: all. */
  onlyDomains?: readonly string[];
  /**
   * Include archived and graduated work items. Default false: those, and everything beneath them (up to a
   * `container` such as the Inbox), are hidden, so nothing hangs loose on the Factory.
   */
  archivedWork?: boolean;
  /** Add den-topic nodes (needs `den`). Default false. */
  denTopics?: boolean;
  /** The den layer's source: one wolf's own topics. */
  den?: { wolf: string; topics: KbDenTopic[] };
  /**
   * Work items from the Work API (all domains; items of unknown domains are ignored). Unset: the items come from the
   * KB's `domains/<d>/work/*.md` files instead (the fallback when the API is not reachable).
   */
  work?: KbWorkSource[];
  now?: () => Date;
  /** The declared domains with their labels and colours. hubd passes its pack.yaml `workspaces`; unset: the KB's own registry (readDomainRegistry). */
  declared?: Record<string, DomainRegistryEntry>;
}

/** A work item as the builder needs it: the Work API's item shape, or the same read from a work file. */
export interface KbWorkSource {
  id: string;
  domain?: string;
  title?: string;
  kind?: string;
  stage?: string;
  /** The archived flag (F6-11). Treated like graduated: the item and its subtree are hidden. */
  archived?: boolean;
  /** A graduated item (the Work API's `graduated`: a date string or true). Treated like archived. */
  graduated?: boolean | string | null;
  /** A container (the Inbox) is never hidden and ends the ancestor walk. */
  container?: boolean;
  partOf?: string | null;
  dependsOn?: string[];
  assignee?: string;
  updated?: string;
}

export class UnknownDomainError extends Error {
  constructor(readonly domain: string) {
    super(`unknown domain: ${domain}`);
    this.name = "UnknownDomainError";
  }
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const COLOR = /^(#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|(rgb|hsl)a?\([0-9.,%\s/-]+\)|[a-z]+)$/i;

const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Domain folders present under `<kbBase>/domains/`, sorted. */
export function listDomainDirs(kbBase: string): string[] {
  return listDomainDirNames(kbBase)
    .filter((name) => !name.startsWith("_") && !name.startsWith(".") && isSafeSegment(name))
    .sort();
}

/** Pre-parses the entries and work files `buildKbGraph` will read, off the event loop, so the sync build that follows is cheap. */
export async function warmKbGraph(roots: Pick<KbRoots, "kbBase">, opts: { onlyDomains?: string[] } = {}): Promise<void> {
  const allow = opts.onlyDomains ? new Set(opts.onlyDomains) : undefined;
  for (const d of listDomainDirs(roots.kbBase).filter((n) => !allow || allow.has(n))) {
    await warmMarkdownDir(join(roots.kbBase, "domains", d, "entries"));
    await warmMarkdownDir(join(roots.kbBase, "domains", d, "work"));
  }
}

export function buildKbGraph(roots: Pick<KbRoots, "kbBase">, opts: BuildKbGraphOptions = {}): KbGraph {
  const registry = opts.declared ?? readDomainRegistry(roots.kbBase);
  const allow = opts.onlyDomains ? new Set(opts.onlyDomains) : undefined;
  const present = listDomainDirs(roots.kbBase).filter((n) => !allow || allow.has(n));
  const domains: KbGraphDomain[] = [...new Set([...present, ...Object.keys(registry).filter((n) => isSafeSegment(n) && (!allow || allow.has(n)))])]
    .sort()
    .map((name) => ({
      name,
      label: registry[name]?.label ?? name.charAt(0).toUpperCase() + name.slice(1),
      ...(registry[name]?.color && COLOR.test(registry[name].color!) ? { color: registry[name].color } : {}),
    }));
  if (opts.domain !== undefined && !present.includes(opts.domain)) throw new UnknownDomainError(opts.domain);
  const layers: KbGraphLayers = { archivedWork: opts.archivedWork === true, denTopics: opts.denTopics === true };

  const nodes = new Map<string, KbGraphNode>();
  const edges: KbGraphEdge[] = [];
  const addNode = (n: Omit<KbGraphNode, "depth">) => {
    if (!nodes.has(n.id)) nodes.set(n.id, { ...n, depth: KB_NODE_DEPTH[n.kind] });
  };
  const hierarchy = (source: string, target: string) => edges.push({ source, target, kind: "hierarchy" });
  const workLinks: Array<{ id: string; dependsOn: string[] }> = [];

  for (const domain of opts.domain ? [opts.domain] : present) {
    const dir = join(roots.kbBase, "domains", domain);
    const domNode = `dom:${domain}`;
    // a file whose frontmatter does not parse is not an entry
    const entries = readMarkdownDir(join(dir, "entries"))
      .filter((e) => Object.keys(e.meta).length > 0)
      .map((e) => ({ ...e, id: str(e.meta.id) ?? e.file.replace(/\.md$/, "") }));
    const sections = readDigestSections(dir);
    const entryById = new Map(entries.map((e) => [e.id, e]));

    addNode({ id: domNode, kind: "domain", label: domains.find((d) => d.name === domain)!.label, domain });

    const placed = new Set<string>();
    const addEntry = (id: string, sectionId?: string) => {
      const e = entryById.get(id)!;
      addNode({
        id: `ent:${id}`,
        kind: "entry",
        label: cap(str(e.meta.title) ?? id, 60),
        domain,
        ...(sectionId ? { sectionId } : {}),
        ...(str(e.meta.summary) ? { summary: str(e.meta.summary) } : {}),
        ...(str(e.meta.kind) ? { entryKind: str(e.meta.kind) } : {}),
        ...(str(e.meta.maturity) ? { maturity: str(e.meta.maturity) } : {}),
        ...(str(e.meta.authority) ? { authority: str(e.meta.authority) } : {}),
        ...(str(e.meta.currency) ? { currency: str(e.meta.currency) } : {}),
        ...(str(e.meta.updated) ? { updated: str(e.meta.updated) } : {}),
      });
    };
    const walk = (list: DigestSection[], parent: string) => {
      for (const s of list) {
        const sid = `sec:${s.sectionId}`;
        if (nodes.has(sid)) continue; // id already taken (another domain, or repeated): keep the first
        addNode({
          id: sid,
          kind: "section",
          label: cap(s.title, 60),
          domain,
          sectionId: s.sectionId,
          ...(s.summary ? { summary: s.summary } : {}),
          ...(s.currency ? { currency: s.currency } : {}),
        });
        hierarchy(parent, sid);
        for (const eid of s.entryIds) {
          if (!entryById.has(eid)) continue; // stale digest: the entry is gone
          if (!placed.has(eid) && nodes.has(`ent:${eid}`)) continue; // owned by another domain: keep the first
          if (!placed.has(eid)) {
            placed.add(eid);
            addEntry(eid, s.sectionId);
          }
          hierarchy(sid, `ent:${eid}`);
        }
        walk(s.children, sid);
      }
    };
    walk(sections, domNode);
    for (const e of entries) {
      if (placed.has(e.id) || nodes.has(`ent:${e.id}`)) continue;
      placed.add(e.id);
      addEntry(e.id);
      hierarchy(domNode, `ent:${e.id}`);
    }

    // Work items: the Work API's when given, else the domain's work files. They hang off one Factory node per
    // domain (dom -> fac -> root work; children under their partOf), like the KB website's graph.
    const source: KbWorkSource[] = opts.work
      ? opts.work.filter((w) => w.domain === domain)
      : readMarkdownDir(join(dir, "work"))
          .filter((w) => w.meta.nodeType === "work")
          .map((w) => ({
            id: str(w.meta.id) ?? w.file.replace(/\.md$/, ""),
            title: str(w.meta.title),
            kind: str(w.meta.kind),
            stage: str(w.meta.stage),
            archived: w.meta.archived === true || w.meta.archived === "true",
            partOf: str(w.meta.partOf),
            dependsOn: strList(w.meta.dependsOn),
            assignee: str(w.meta.assignee),
            updated: str(w.meta.updated),
          }));
    const byId = new Map(source.map((w) => [w.id, w]));
    const retired = (w: KbWorkSource) =>
      w.archived === true ||
      w.stage === "archived" || // legacy stage: file-sourced items predate the flag
      (w.graduated !== undefined && w.graduated !== null && w.graduated !== false && w.graduated !== "");
    // Hidden when the item or any ancestor (walking partOf, stopping at a container) is archived or graduated.
    const hidden = (w: KbWorkSource) => {
      const walked = new Set<string>();
      for (let c: KbWorkSource | undefined = w; c && !c.container && !walked.has(c.id); c = c.partOf ? byId.get(c.partOf) : undefined) {
        if (retired(c)) return true;
        walked.add(c.id);
      }
      return false;
    };
    const live = source.filter((w) => typeof w.id === "string" && w.id !== "" && (layers.archivedWork || !hidden(w)) && !nodes.has(`work:${w.id}`));
    if (live.length === 0) continue;
    const facNode = `fac:${domain}`;
    addNode({ id: facNode, kind: "factory", label: "Factory", domain });
    hierarchy(domNode, facNode);
    const ids = new Set(live.map((w) => w.id));
    const parentOf = new Map(live.map((w) => [w.id, w.partOf || undefined]));
    const inCycle = (start: string) => {
      const walked = new Set<string>();
      for (let c = parentOf.get(start); c !== undefined && ids.has(c); c = parentOf.get(c)) {
        if (c === start) return true;
        if (walked.has(c)) return false;
        walked.add(c);
      }
      return false;
    };
    for (const w of live) {
      if (nodes.has(`work:${w.id}`)) continue; // duplicate id: keep the first
      const partOf = inCycle(w.id) ? undefined : w.partOf || undefined;
      addNode({
        id: `work:${w.id}`,
        kind: "work",
        label: cap(w.title || w.id, 60),
        domain,
        workKind: w.kind || kindOfRole("unit"),
        stage: w.stage || stageNameOfPhase("open", w.kind, undefined, "last"),
        ...(w.archived === true ? { archived: true } : {}),
        ...(w.graduated !== undefined && w.graduated !== null && w.graduated !== false && w.graduated !== "" ? { graduated: true } : {}),
        ...(w.assignee ? { assignee: w.assignee } : {}),
        ...(w.updated ? { updated: w.updated } : {}),
      });
      if (partOf && ids.has(partOf)) {
        hierarchy(`work:${partOf}`, `work:${w.id}`);
        edges.push({ source: `work:${w.id}`, target: `work:${partOf}`, kind: "partOf" });
      } else {
        hierarchy(facNode, `work:${w.id}`);
      }
      workLinks.push({ id: w.id, dependsOn: w.dependsOn ?? [] });
    }
  }

  if (layers.denTopics && opts.den) {
    const { wolf, topics } = opts.den;
    const denId = (t: string) => `den:${wolf}:${t}`;
    for (const t of [...topics].sort((a, b) => cmp(a.id, b.id))) {
      addNode({
        id: denId(t.id),
        kind: "den-topic",
        label: cap(t.title || t.id, 60),
        wolf,
        ...(t.summary ? { summary: t.summary } : {}),
        ...(t.updated ? { updated: t.updated } : {}),
        promotable: t.promotable,
      });
    }
  }

  for (const w of workLinks) for (const dep of w.dependsOn) edges.push({ source: `work:${w.id}`, target: `work:${dep}`, kind: "dependsOn" });

  // Never dangle, never duplicate, always the same order.
  const seen = new Set<string>();
  const clean = edges
    .filter((e) => e.source !== e.target && nodes.has(e.source) && nodes.has(e.target))
    .filter((e) => {
      const key = `${e.source}\0${e.target}\0${e.kind}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => cmp(a.source, b.source) || cmp(a.target, b.target) || cmp(a.kind, b.kind));

  return {
    nodes: [...nodes.values()].sort((a, b) => a.depth - b.depth || cmp(a.id, b.id)),
    edges: clean,
    layers,
    domain: opts.domain ?? null,
    domains,
    generated: (opts.now?.() ?? new Date()).toISOString(),
  };
}
