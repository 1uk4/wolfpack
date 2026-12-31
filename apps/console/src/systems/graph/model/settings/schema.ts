import { CLUSTER_LABEL_SIZE_LADDER, EDGE_WIDTH_LADDER, LABEL_SIZE_LADDER, LABEL_ZOOM_LADDER, NODE_SIZE_LADDER, snapToLadder } from "./ladders.ts";
import { DEFAULT_LIVE_SETTINGS, sanitizeLiveSettings, type LiveSettings } from "./live.ts";
import { DEFAULT_PHYSICS_TUNING, DEFAULT_REGION_TUNING, sanitizePhysicsTuning, sanitizeRegionTuning, type PhysicsTuning, type RegionTuning } from "./tuning.ts";

/** What the region glow (and the cluster pull) groups nodes by. */
export type GroupBy = "domain" | "section";

/** One circle for everything, or one per domain. */
export type LayoutMode = "circle" | "planets";

/** The optional graph layers. Open work and the KB itself are always on. */
export interface GraphLayerToggles {
  /** The Board switch: show the work-item nodes (features, tasks...) and their edges. Applied client-side (filterWorkLayer). Default on. */
  work: boolean;
  /** The Workspaces switch: show Workspace nodes (`facs:`), branch trees (`br:`) and the workspace glow groups. Applied client-side (filterWorkspaces). Default on. */
  workspaces: boolean;
}
const DEFAULT_GRAPH_LAYERS: GraphLayerToggles = { work: true, workspaces: true };

export interface GraphRenderSettings {
  /** Always "world": nodeSize, labelSize and regions.dilation are world units. A stored file in any other unit has those fields reset. */
  sizeUnits: "world";
  nodeSize: number;
  edgeWidth: number;
  labelZoom: number;
  /** Zoom multiplier per section level for section labels: 1 = every level together, 3 = far apart. */
  sectionDepthStep: number;
  labelSize: number;
  clusterLabels: boolean;
  clusterLabelSize: number;
  regions: RegionTuning;
  physics: PhysicsTuning;
  /** Region glow + cluster pull grouping. Default "domain". */
  groupBy: GroupBy;
  layoutMode: LayoutMode;
  /** Optional layers; default KB + open work only. */
  layers: GraphLayerToggles;
  /** Domain filter (domain names ticked in the Show block), null = all domains. A saved single `domain` migrates to `[domain]`. */
  domains: string[] | null;
  /** Wolves shown on the map (names ticked), null = all. Unticked wolves are hidden in the live overlay and the replay. */
  wolves: string[] | null;
  /** Dependency arrows on the map when zoomed into a Factory. */
  depArrows: boolean;
  /** The live pack overlay (wolves, threads, pulses). */
  live: LiveSettings;
  /** Private view: blur or hide every personal title and detail on the graph page; the visuals stay. Default off. */
  privateView: boolean;
}

export const DEFAULT_RENDER_SETTINGS: GraphRenderSettings = {
  sizeUnits: "world",
  nodeSize: 2,
  edgeWidth: 1,
  labelZoom: 0.5,
  sectionDepthStep: 1.6,
  labelSize: 3,
  clusterLabels: true,
  clusterLabelSize: 14,
  regions: DEFAULT_REGION_TUNING,
  physics: DEFAULT_PHYSICS_TUNING,
  groupBy: "domain",
  layoutMode: "circle",
  layers: DEFAULT_GRAPH_LAYERS,
  domains: null,
  wolves: null,
  depArrows: false,
  live: DEFAULT_LIVE_SETTINGS,
  privateView: false,
};

/** A list of names: trimmed, deduplicated, blanks and over-long entries dropped; null when not an array or nothing is left (null = all). */
function nameList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out = [
    ...new Set(
      v
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter((x) => x !== "" && x.length <= 128),
    ),
  ];
  return out.length > 0 ? out : null;
}

function onLadder(value: unknown, fallback: number, ladder: readonly number[]): number {
  return typeof value === "number" && Number.isFinite(value) ? snapToLadder(value, ladder) : fallback;
}

/**
 * Validate a stored settings value into a complete one. Never throws and does not touch its input: unknown keys drop,
 * ladder fields snap to a stop, a missing or invalid value takes the default. Sizes saved in another unit
 * (no `sizeUnits: "world"`) reset nodeSize, labelSize and regions.dilation, whose meaning changed.
 */
export function sanitizeRenderSettings(input: unknown): GraphRenderSettings {
  const r = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_RENDER_SETTINGS;
  const world = r.sizeUnits === "world";
  const regions = sanitizeRegionTuning(r.regions);
  if (!world) regions.dilation = d.regions.dilation;
  const layers = (typeof r.layers === "object" && r.layers !== null ? r.layers : {}) as Partial<GraphLayerToggles>;
  const flag = (v: unknown, dflt: boolean) => (typeof v === "boolean" ? v : dflt);
  return {
    sizeUnits: "world",
    nodeSize: world ? onLadder(r.nodeSize, d.nodeSize, NODE_SIZE_LADDER) : d.nodeSize,
    edgeWidth: onLadder(r.edgeWidth, d.edgeWidth, EDGE_WIDTH_LADDER),
    labelZoom: onLadder(r.labelZoom, d.labelZoom, LABEL_ZOOM_LADDER),
    sectionDepthStep:
      typeof r.sectionDepthStep === "number" && Number.isFinite(r.sectionDepthStep)
        ? Math.min(3, Math.max(1, Math.round(r.sectionDepthStep * 10) / 10))
        : d.sectionDepthStep,
    labelSize: world ? onLadder(r.labelSize, d.labelSize, LABEL_SIZE_LADDER) : d.labelSize,
    clusterLabels: flag(r.clusterLabels, d.clusterLabels),
    clusterLabelSize: onLadder(r.clusterLabelSize, d.clusterLabelSize, CLUSTER_LABEL_SIZE_LADDER),
    regions,
    physics: sanitizePhysicsTuning(r.physics),
    groupBy: r.groupBy === "section" ? "section" : "domain",
    layoutMode: r.layoutMode === "planets" ? "planets" : "circle",
    layers: {
      work: flag(layers.work, DEFAULT_GRAPH_LAYERS.work),
      workspaces: flag(layers.workspaces, DEFAULT_GRAPH_LAYERS.workspaces),
    },
    domains: nameList(r.domains) ?? nameList(typeof r.domain === "string" ? [r.domain] : null),
    wolves: nameList(r.wolves),
    depArrows: r.depArrows === true,
    live: sanitizeLiveSettings(r.live as Partial<LiveSettings> | null | undefined),
    privateView: r.privateView === true,
  };
}
