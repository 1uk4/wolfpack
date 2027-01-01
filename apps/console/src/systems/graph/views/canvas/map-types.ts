import type { Planet } from "../../model/planets.ts";
import type { FeatureProgress } from "../../model/feature-progress";
import type { Camera } from "../../model/graph-persistence";
import type { Position, Pt } from "../../model/geometry";
import type { OverlayHit } from "./live-overlay";

/** One node to draw: world-space position, the short glanceable label and the draw style (kb-graph-model nodeStyle / domain colour). */
export type CanvasNode = {
  id: string;
  x: number;
  y: number;
  label: string;
  /** Fill / outline colour, "#rrggbb" (the node's domain hue). */
  color?: string;
  /** Radius multiplier over the nodeSize setting (default 1). */
  radius?: number;
  /** "disc" = filled, "ring" = hollow outline (default disc). */
  shape?: "disc" | "ring";
  /** Ring outline weight as a fraction of the radius. */
  ring?: number;
  /** Drawn faded. */
  dim?: boolean;
  /** Multiplier on the labelZoom gate: below 1 the label shows only after zooming further in (default 1). */
  labelGate?: number;
  /** Work with an unshipped prerequisite: drawn with an outer ring. */
  blocked?: boolean;
};

/** One undirected-looking edge (no arrowheads; direction is irrelevant on the canvas). `faint` edges (related / wikilink) draw lighter. */
export type CanvasEdge = {
  from: string;
  to: string;
  faint?: boolean;
};

/** One cluster region: member node ids, its label (or null) and its tint ("#rrggbb", the domain hue). */
export interface CanvasCluster {
  id: string;
  label: string | null;
  members: string[];
  color: string;
}

/** One visual group: all its member node ids (layout pull) and the members per domain (the bubble). */
export type CanvasGroup = {
  id: string;
  label: string;
  color: string;
  /** Workspace groups: the centre glyph, "git-branch" or "folder" (lucide). */
  icon?: string | null;
  members: string[];
  parts: string[][];
};

/** The theme colours the renderer paints with, each "#rrggbb". */
export interface CanvasColors {
  node: string;
  edge: string;
  label: string;
  hoverText: string;
}

export type CanvasData = {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  clusters?: CanvasCluster[];
  colors?: CanvasColors;
  fontFamily?: string;
  /** Dependency edges, prerequisite -> dependent: arrows drawn only when zoomed into a Factory region (see buildDepDrawList). */
  depEdges?: CanvasEdge[];
  /** Dependency edges inside one Factory: weak layout springs. */
  depSprings?: CanvasEdge[];
  /** Per work-link rest lengths (`from|to`); links not in it use the uniform distance. */
  linkLengths?: ReadonlyMap<string, number>;
  /** Hierarchy depth per node id, for the depth anchoring (domain 0 → section → entry → work). Absent = no anchoring. */
  depths?: ReadonlyMap<string, number>;
  /** Work node id -> completed share of its child work items; the live layer draws the feature wolf's ring from it. */
  featureProgress?: ReadonlyMap<string, FeatureProgress>;
  planets?: ReadonlyArray<Planet> | undefined;
  /** Nested sub-halos (the Factory subtree), painted over the cluster regions in the same bitmap; no labels, no layout pull. */
  subClusters?: CanvasCluster[];
  /** Visual groups of domains: a big soft bubble behind the domain regions, a title, a gentle layout pull. */
  groups?: CanvasGroup[];
  /** Workspace glyphs: git-branch or folder on a Workspace (`facs:`) node. Drawn in place of the node disc. */
  glyphs?: { node: string; icon: "git-branch" | "folder"; color: string }[];
  /** Workspace trees for the live lean: the Workspace node plus its branch nodes, per `ws:<name>`. */
  wsTrees?: { id: string; members: string[]; branches?: { node: string; branch: string; parent: string | null; thread: string | null }[] }[];
};

export type RendererCallbacks = {
  /** A node was clicked or tapped (not dragged); `screenPos` is its position in CSS pixels. */
  onSelect(nodeId: string, screenPos: Pt): void;
  /** The empty stage was clicked (a press that did not move). */
  onStageClick?: () => void;
  /** The camera moved (pan, zoom, fit); the caller debounces the save. */
  onCameraMove?: (camera: Camera) => void;
  /** A node was double-clicked. */
  onNodeDoubleClick?: (nodeId: string) => void;
  /** The layout settled and something moved: every node's position (the caller PUTs it to the positions store). */
  onCommit(positions: Readonly<Record<string, Position>>): void;
  /** Live overlay: the pointer is over a wolf / thread / subagent (null = left it). */
  onOverlayHover?: (hit: OverlayHit | null) => void;
  /** Live overlay: a click or tap (not a drag) landed on one. */
  onOverlaySelect?: (hit: OverlayHit, pointerType: string) => void;
};
