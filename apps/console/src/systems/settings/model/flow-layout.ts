// Pure layered layout for the Flow view (elkjs): triggers first and stores last, orthogonal edges, labels placed by ELK. No DOM: sizes are a deterministic text estimate. elkjs is fetched at the first layout.
import type { SystemMap } from "@wolfpack/protocol";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";
import { edgeText } from "./edge-text";
import { loadElk } from "./load-elk";
import { flowLanes, type FlowNode } from "./system-map";

export interface LayoutNodeIn {
  id: string;
  lane: number;
  w: number;
  h: number;
}
export interface LayoutEdgeIn {
  id: string;
  from: string;
  to: string;
  label: string;
}
export interface Pt {
  x: number;
  y: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface FlowLayout {
  width: number;
  height: number;
  nodes: (Box & { id: string })[];
  /** `back` edges really run against the drawing (their target is drawn left of their source): they are not routed, the view says so in words. */
  edges: { id: string; points: Pt[]; label: Box | null; back: boolean }[];
  /** Left edge and width of each lane's column, for the headers. */
  lanes: { x: number; w: number }[];
}

const CHAR = 6.6,
  SMALL = 5.8,
  PAD = 24;
export const NODE_W = 128;
export const LABEL_MAX_W = 48;
export const LABEL_H = 20;
export const HEADER_H = 28;

/** Lines a text takes when wrapped by word at `width` px with `per` px per character (a generous per-character width, so the estimate is never short). */
function wrapLines(text: string, width: number, per: number): number {
  let lines = 1,
    cur = 0;
  for (const t of text.split(/\s+/).filter(Boolean)) {
    const tw = Math.ceil(t.length * per);
    if (cur && cur + per + tw > width) {
      lines++;
      cur = tw;
    } else cur += (cur ? per : 0) + tw;
  }
  return lines;
}
const TITLE_PX = 7.6,
  SUB_PX = 6.6;

/**
 * A conservative height for a card: wrapped title (14px lines of 20px) plus the sub line (12px lines of 16px) plus choice chips, plus padding.
 * The card is drawn at exactly this height with its overflow hidden, so it can never grow into its neighbour.
 */
export function estimateNodeSize(n: Pick<FlowNode, "label" | "sub" | "choices" | "kind">): { w: number; h: number } {
  const inner = NODE_W - (n.kind === "trigger" ? 36 : 28);
  const title = n.choices?.length ? `${n.label} (one of ${n.choices.length} types)` : n.label;
  let h = 20 + wrapLines(title, inner, TITLE_PX) * 20;
  if (n.choices?.length) {
    let x = 0,
      rows = 1;
    for (const c of n.choices) {
      const cw = Math.ceil(c.label.length * SUB_PX) + 18;
      if (x + cw > inner && x > 0) {
        rows++;
        x = 0;
      }
      x += cw + 4;
    }
    h += rows * 28 + 4;
  } else h += wrapLines(n.kind === "model" ? `${n.sub} · smart` : n.sub, inner, SUB_PX) * 16;
  return { w: NODE_W, h: Math.max(56, h) };
}
/** A label chip: as wide as its longest word (at least LABEL_MAX_W, never narrower than a word), wrapped by word, so no text is ever cut. */
export function estimateLabelSize(text: string): { w: number; h: number } {
  const words = text.split(/\s+/).filter(Boolean);
  const wordW = (t: string): number => Math.ceil(t.length * SMALL) + 10;
  const w = Math.max(LABEL_MAX_W, ...words.map(wordW));
  const full = wordW(text);
  if (full <= w) return { w: full, h: 8 + 14 };
  let lines = 1,
    cur = 0;
  for (const t of words) {
    const tw = Math.ceil(t.length * SMALL) + (cur ? SMALL : 0);
    if (cur && cur + tw + 10 > w) {
      lines++;
      cur = Math.ceil(t.length * SMALL);
    } else cur += tw;
  }
  return { w, h: 8 + lines * 14 };
}

/** Edges that point back to a node already on the path (depth-first from the nodes nothing points at, in input order). */
function backEdges(nodes: LayoutNodeIn[], edges: LayoutEdgeIn[]): Set<string> {
  const out = new Map<string, LayoutEdgeIn[]>();
  const hasIn = new Set(edges.map((e) => e.to));
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  const state = new Map<string, 1 | 2>(),
    back = new Set<string>();
  const visit = (id: string): void => {
    state.set(id, 1);
    for (const e of out.get(id) ?? []) {
      if (state.get(e.to) === 1) back.add(e.id);
      else if (!state.has(e.to)) visit(e.to);
    }
    state.set(id, 2);
  };
  for (const n of nodes) if (!hasIn.has(n.id) && !state.has(n.id)) visit(n.id);
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);
  return back;
}

/** Lay out nodes (with sizes and a lane) and labelled edges. Triggers (lane 0) are pinned to the first layer and stores (last lane) to the last, the rest flows by edges; all coordinates are >= 0. */
export async function layoutFlow(nodes: LayoutNodeIn[], allEdges: LayoutEdgeIn[]): Promise<FlowLayout> {
  const backIds = backEdges(nodes, allEdges);
  let g = await runElk(
    nodes,
    allEdges.filter((e) => !backIds.has(e.id)),
  );
  // A loop-closing edge that still points forward in the drawing (a store pinned last) is routed too; only real backward ones stay unrouted.
  const pos = new Map((g.children ?? []).map((c) => [c.id, c]));
  const forward = allEdges.filter((e) => backIds.has(e.id) && (pos.get(e.to)?.x ?? 0) >= (pos.get(e.from)?.x ?? 0) + (pos.get(e.from)?.width ?? 0));
  if (forward.length)
    g = await runElk(
      nodes,
      allEdges.filter((e) => !backIds.has(e.id) || forward.includes(e)),
    );
  return assemble(nodes, allEdges, g);
}

async function runElk(nodes: LayoutNodeIn[], edges: LayoutEdgeIn[]): Promise<ElkNode> {
  const last = Math.max(...nodes.map((n) => n.lane));
  const input: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.padding": "[top=8,left=8,bottom=8,right=8]",
      "elk.spacing.nodeNode": "20",
      "elk.layered.spacing.nodeNodeBetweenLayers": "12",
      "elk.spacing.edgeNode": "12",
      "elk.layered.spacing.edgeNodeBetweenLayers": "10",
      "elk.spacing.edgeEdge": "14",
      "elk.layered.spacing.edgeEdgeBetweenLayers": "14",
      "elk.spacing.edgeLabel": "2",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
    },
    children: nodes.map((n) => ({
      id: n.id,
      width: n.w,
      height: n.h,
      layoutOptions:
        n.lane === 0
          ? { "elk.layered.layering.layerConstraint": "FIRST" }
          : n.lane === last
            ? { "elk.layered.layering.layerConstraint": "LAST" }
            : ({} as Record<string, string>),
    })),
    edges: edges.map((e) => {
      const s = estimateLabelSize(e.label);
      return {
        id: e.id,
        sources: [e.from],
        targets: [e.to],
        labels: [{ id: `${e.id}#l`, text: e.label, width: s.w, height: s.h, layoutOptions: { "elk.edgeLabels.placement": "CENTER" } }],
      };
    }),
  };
  return (await loadElk()).layout(input);
}

function assemble(nodes: LayoutNodeIn[], allEdges: LayoutEdgeIn[], g: ElkNode): FlowLayout {
  const outNodes = (g.children ?? []).map((c) => ({ id: c.id, x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0 }));
  const laid = new Map((g.edges ?? []).map((e) => [e.id, e]));
  const outEdges = allEdges.map((def) => {
    const e = laid.get(def.id);
    if (!e) return { id: def.id, points: [], label: null, back: true };
    const sec = (e as { sections?: { startPoint: Pt; endPoint: Pt; bendPoints?: Pt[] }[] }).sections?.[0];
    const l = (e as ElkExtendedEdge).labels?.[0];
    return {
      id: e.id,
      back: false,
      points: sec ? [sec.startPoint, ...(sec.bendPoints ?? []), sec.endPoint] : [],
      label: l && l.x !== undefined && l.y !== undefined ? { x: l.x, y: l.y, w: l.width ?? 0, h: l.height ?? 0 } : null,
    };
  });
  const lanes: { x: number; w: number }[] = [];
  for (const n of nodes) {
    const o = outNodes.find((x) => x.id === n.id)!;
    const l = lanes[n.lane];
    lanes[n.lane] = l ? { x: Math.min(l.x, o.x), w: Math.max(l.x + l.w, o.x + o.w) - Math.min(l.x, o.x) } : { x: o.x, w: o.w };
  }
  let width = g.width ?? 0,
    height = g.height ?? 0;
  for (const n of outNodes) {
    width = Math.max(width, n.x + n.w);
    height = Math.max(height, n.y + n.h);
  }
  for (const e of outEdges) {
    for (const p of e.points) {
      width = Math.max(width, p.x);
      height = Math.max(height, p.y);
    }
    if (e.label) {
      width = Math.max(width, e.label.x + e.label.w);
      height = Math.max(height, e.label.y + e.label.h);
    }
  }
  return { width, height, nodes: outNodes, edges: outEdges, lanes };
}

/** The layout of a whole map: its flowLanes nodes sized by estimate, its edges labelled with edgeText. */
export async function layoutMap(map: SystemMap): Promise<FlowLayout> {
  const lanes = flowLanes(map);
  const nodes = lanes.flatMap((l, lane) => l.nodes.map((n) => ({ id: n.id, lane, ...estimateNodeSize(n) })));
  return layoutFlow(
    nodes,
    map.edges.map((e, i) => ({ id: `e${i}`, from: e.from, to: e.to, label: edgeText(map, e) })),
  );
}
