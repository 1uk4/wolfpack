// Pure layered layout for the Flow view (elkjs): triggers first and stores last, orthogonal edges, labels placed by ELK. No DOM: sizes are a deterministic text estimate.
import type { SystemMap } from "@wolfpack/protocol";
import ELK, { type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk.bundled.js";
import { edgeText } from "./edge-text";
import { flowLanes, type FlowNode } from "./system-map";

export interface LayoutNodeIn { id: string; lane: number; w: number; h: number }
export interface LayoutEdgeIn { id: string; from: string; to: string; label: string }
export interface Pt { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }
export interface FlowLayout {
	width: number;
	height: number;
	nodes: (Box & { id: string })[];
	edges: { id: string; points: Pt[]; label: Box | null }[];
	/** Left edge and width of each lane's column, for the headers. */
	lanes: { x: number; w: number }[];
}

const CHAR = 7, SMALL = 6.2, PAD = 24;
export const NODE_W = 232;
export const LABEL_H = 20;
export const HEADER_H = 28;

/** A text-width estimate for a card: wrapped label lines plus sub line plus choice chips. */
export function estimateNodeSize(n: Pick<FlowNode, "label" | "sub" | "choices" | "kind">): { w: number; h: number } {
	const per = Math.floor((NODE_W - PAD) / CHAR);
	const lines = Math.max(1, Math.ceil(n.label.length / per));
	let h = 16 + lines * 20 + 18;
	if (n.choices?.length) {
		let x = 0, rows = 1;
		for (const c of n.choices) {
			const cw = Math.ceil(c.label.length * SMALL) + 18;
			if (x + cw > NODE_W - PAD && x > 0) { rows++; x = 0; }
			x += cw + 4;
		}
		h += rows * 28 + 4;
	}
	return { w: NODE_W, h: Math.max(56, h) };
}
export const estimateLabelSize = (text: string): { w: number; h: number } => ({ w: Math.ceil(text.length * SMALL) + 14, h: LABEL_H });

const elk = new ELK();

/** Lay out nodes (with sizes and a lane) and labelled edges. Triggers (lane 0) are pinned to the first layer and stores (last lane) to the last, the rest flows by edges; all coordinates are >= 0. */
export async function layoutFlow(nodes: LayoutNodeIn[], edges: LayoutEdgeIn[]): Promise<FlowLayout> {
	const last = Math.max(...nodes.map((n) => n.lane));
	const input: ElkNode = {
		id: "root",
		layoutOptions: {
			"elk.algorithm": "layered",
			"elk.direction": "RIGHT",
			"elk.edgeRouting": "ORTHOGONAL",
			"elk.padding": "[top=8,left=8,bottom=8,right=8]",
			"elk.spacing.nodeNode": "28",
			"elk.layered.spacing.nodeNodeBetweenLayers": "72",
			"elk.spacing.edgeNode": "20",
			"elk.layered.spacing.edgeNodeBetweenLayers": "20",
			"elk.spacing.edgeEdge": "14",
			"elk.layered.spacing.edgeEdgeBetweenLayers": "14",
			"elk.spacing.edgeLabel": "6",
			"elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
			"elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
		},
		children: nodes.map((n) => ({ id: n.id, width: n.w, height: n.h, layoutOptions: n.lane === 0 ? { "elk.layered.layering.layerConstraint": "FIRST" } : n.lane === last ? { "elk.layered.layering.layerConstraint": "LAST" } : ({} as Record<string, string>) })),
		edges: edges.map((e) => {
			const s = estimateLabelSize(e.label);
			return { id: e.id, sources: [e.from], targets: [e.to], labels: [{ id: `${e.id}#l`, text: e.label, width: s.w, height: s.h, layoutOptions: { "elk.edgeLabels.placement": "CENTER" } }] };
		}),
	};
	const g = await elk.layout(input);
	const outNodes = (g.children ?? []).map((c) => ({ id: c.id, x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0 }));
	const outEdges = (g.edges ?? []).map((e) => {
		const sec = (e as { sections?: { startPoint: Pt; endPoint: Pt; bendPoints?: Pt[] }[] }).sections?.[0];
		const l = (e as ElkExtendedEdge).labels?.[0];
		return {
			id: e.id,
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
	let width = g.width ?? 0, height = g.height ?? 0;
	for (const n of outNodes) { width = Math.max(width, n.x + n.w); height = Math.max(height, n.y + n.h); }
	for (const e of outEdges) { for (const p of e.points) { width = Math.max(width, p.x); height = Math.max(height, p.y); } if (e.label) { width = Math.max(width, e.label.x + e.label.w); height = Math.max(height, e.label.y + e.label.h); } }
	return { width, height, nodes: outNodes, edges: outEdges, lanes };
}

/** The layout of a whole map: its flowLanes nodes sized by estimate, its edges labelled with edgeText. */
export async function layoutMap(map: SystemMap): Promise<FlowLayout> {
	const lanes = flowLanes(map);
	const nodes = lanes.flatMap((l, lane) => l.nodes.map((n) => ({ id: n.id, lane, ...estimateNodeSize(n) })));
	return layoutFlow(nodes, map.edges.map((e, i) => ({ id: `e${i}`, from: e.from, to: e.to, label: edgeText(map, e) })));
}
