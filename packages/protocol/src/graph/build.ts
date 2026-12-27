import { GRAPH_LABEL_MAX } from "./positions.js";
import { PACK_GRAPH_VERSION, type PackGraph, type PackGraphEdge, type PackGraphNode } from "./schema.js";

/**
 * Plain-data input for buildGraph. No I/O, no content: titles and labels only, counts for the rest.
 * Live fields (presence, running, waiting) are not input: the client layers them from /v1/events.
 */
export interface GraphInput {
  pack: string;
  /** ms epoch stamped on the result. */
  at: number;
  machines: { id: string; name?: string }[];
  /** `git` marks a git-backed workspace (emitted as counts.git: 1); `folder` marks an explicit folder workspace (counts.folder: 1); neither means the hub did not say. */
  workspaces: { id: string; label?: string; git?: boolean; folder?: boolean }[];
  wolves: { name: string; machine: string; /** Workspaces the wolf works in. */ workspaces?: string[] }[];
  threads: { id: string; wolf: string; label?: string; workspace?: string; /** Full id of the bound work item. */ task?: string }[];
  /** Only "open" and "touched" entries are drawn; "idle" ones are dropped. */
  kbEntries: { id: string; domain: string; title: string; state: "open" | "touched" | "idle"; touchedBy?: { wolf: string; mode: "reads" | "writes" }[] }[];
  /** Optional (F7 later). Only `open` items are drawn. */
  workItems?: { id: string; domain: string; title: string; open: boolean; partOf: string | null; dependsOn: string[] }[];
  /** Memory pipeline state: counts only. */
  memory?: { pending: number; topics: { wolf: string; name: string; entries: number }[] };
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const edgeKey = (e: PackGraphEdge) => `${e.from}\u0000${e.to}\u0000${e.kind}`;

export function buildGraph(input: GraphInput): PackGraph {
  const nodes = new Map<string, PackGraphNode>();
  const edges = new Map<string, PackGraphEdge>();
  // The wire schema caps a label at 120 chars; one long work title made the client reject the whole graph (no wolves, no Home drawn).
  const addNode = (n: PackGraphNode) => nodes.set(n.id, n.label.length > GRAPH_LABEL_MAX ? { ...n, label: `${n.label.slice(0, GRAPH_LABEL_MAX - 1)}…` } : n);
  const addEdge = (from: string, to: string, kind: PackGraphEdge["kind"]) => edges.set(edgeKey({ from, to, kind }), { from, to, kind });

  addNode({ id: "hub", kind: "hub", label: "hub" });
  for (const m of input.machines) {
    addNode({ id: `mach:${m.id}`, kind: "machine", label: m.name ?? m.id });
    addEdge("hub", `mach:${m.id}`, "hosts");
  }
  for (const w of input.workspaces) addNode({ id: `ws:${w.id}`, kind: "workspace", label: w.label ?? w.id });
  for (const w of input.wolves) {
    addNode({ id: `wolf:${w.name}`, kind: "wolf", label: w.name });
    addEdge(`mach:${w.machine}`, `wolf:${w.name}`, "hosts");
    for (const ws of w.workspaces ?? []) addEdge(`wolf:${w.name}`, `ws:${ws}`, "in");
  }

  const openWork = (input.workItems ?? []).filter((i) => i.open);
  const openWorkIds = new Set(openWork.map((i) => i.id));
  for (const i of openWork) {
    addNode({ id: `work:${i.id}`, kind: "work-item", label: i.title, workspace: i.domain });
    if (nodes.has(`ws:${i.domain}`)) addEdge(`work:${i.id}`, `ws:${i.domain}`, "in");
  }
  for (const i of openWork) {
    if (i.partOf && openWorkIds.has(i.partOf)) addEdge(`work:${i.id}`, `work:${i.partOf}`, "child-of");
    for (const d of i.dependsOn) if (openWorkIds.has(d)) addEdge(`work:${i.id}`, `work:${d}`, "depends-on");
  }

  for (const t of input.threads) {
    addNode({ id: `thr:${t.id}`, kind: "thread", label: t.label ?? t.id, ...(t.workspace ? { workspace: t.workspace } : {}) });
    addEdge(`wolf:${t.wolf}`, `thr:${t.id}`, "runs");
    if (t.workspace) addEdge(`thr:${t.id}`, `ws:${t.workspace}`, "in");
    if (t.task && openWorkIds.has(t.task)) addEdge(`thr:${t.id}`, `work:${t.task}`, "bound-to");
  }

  const perDomain = new Map<string, number>();
  for (const e of input.kbEntries) {
    if (e.state === "idle") continue;
    addNode({ id: `ent:${e.id}`, kind: "kb-entry", label: e.title, workspace: e.domain });
    addEdge(`ent:${e.id}`, `dom:${e.domain}`, "in");
    perDomain.set(e.domain, (perDomain.get(e.domain) ?? 0) + 1);
    for (const t of e.touchedBy ?? []) addEdge(`wolf:${t.wolf}`, `ent:${e.id}`, t.mode);
  }
  for (const [domain, entries] of perDomain) addNode({ id: `dom:${domain}`, kind: "kb-domain", label: domain, counts: { entries } });

  if (input.memory) {
    addNode({ id: "memory-pipeline", kind: "memory-pipeline", label: "memory", counts: { pending: input.memory.pending } });
    for (const t of input.memory.topics) {
      addNode({ id: `den:${t.wolf}:${t.name}`, kind: "den-topic", label: t.name, counts: { entries: t.entries } });
      addEdge(`den:${t.wolf}:${t.name}`, `wolf:${t.wolf}`, "in");
    }
  }

  // Per-workspace member counts (only workspaces that exist as ws: nodes).
  for (const w of input.workspaces) {
    const n = nodes.get(`ws:${w.id}`);
    if (!n) continue;
    const workItems = openWork.filter((i) => i.domain === w.id).length;
    const threads = input.threads.filter((t) => t.workspace === w.id).length;
    const kbEntries = input.kbEntries.filter((e) => e.state !== "idle" && e.domain === w.id).length;
    nodes.set(n.id, { ...n, counts: { workItems, threads, kbEntries, ...(w.git ? { git: 1 } : {}), ...(w.folder ? { folder: 1 } : {}) } });
  }

  const sortedEdges = [...edges.values()].sort((a, b) => (edgeKey(a) < edgeKey(b) ? -1 : edgeKey(a) > edgeKey(b) ? 1 : 0));
  return { v: PACK_GRAPH_VERSION, pack: input.pack, at: input.at, nodes: [...nodes.values()].sort(byId), edges: sortedEdges };
}
