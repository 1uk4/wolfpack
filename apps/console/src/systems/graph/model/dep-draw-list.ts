/**
 * The dependency draw list — pure. Decides WHICH dependency arrows the canvas
 * draws for a camera; the renderer only strokes what this returns.
 *
 *   - nothing above the zoom threshold (ratio > maxRatio);
 *   - only edges with both endpoints inside the same Factory region that is
 *     in view (its members' bounding box meets the viewport).
 */

import { DEP_ARROW_MAX_RATIO } from "./dep-palette.ts";

export const edgeKey = (from: string, to: string): string => `${from}|${to}`;

/** An arrow from a prerequisite (`from`) to its dependent (`to`). */
export interface DepArrow {
  from: string;
  to: string;
}

export interface DepDrawInput {
  /** Dependency edges, prerequisite -> dependent. */
  edges: ReadonlyArray<{ from: string; to: string }>;
  /** Factory regions (member node ids). */
  factories: ReadonlyArray<{ members: ReadonlyArray<string> }>;
  positions: ReadonlyMap<string, { x: number; y: number }>;
  /** World-space viewport. */
  viewport: { minX: number; minY: number; maxX: number; maxY: number };
  /** Camera ratio (kFit / k). */
  ratio: number;
  maxRatio?: number;
  /** World padding added around each Factory's bounding box. */
  pad?: number;
}

export interface DepDrawList {
  arrows: DepArrow[];
}

export function buildDepDrawList(input: DepDrawInput): DepDrawList {
  const maxRatio = input.maxRatio ?? DEP_ARROW_MAX_RATIO;
  if (!(input.ratio <= maxRatio)) return { arrows: [] };
  const { viewport: vp, positions } = input;
  const pad = input.pad ?? 0;

  // Factory regions in view -> member id sets.
  const regions: Set<string>[] = [];
  for (const f of input.factories) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of f.members) {
      const p = positions.get(id);
      if (!p) continue;
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    if (minX > maxX) continue;
    if (maxX + pad < vp.minX || minX - pad > vp.maxX || maxY + pad < vp.minY || minY - pad > vp.maxY) continue;
    regions.push(new Set(f.members));
  }
  if (regions.length === 0) return { arrows: [] };

  const seen = new Set<string>();
  const arrows: DepArrow[] = [];
  for (const { from, to } of input.edges) {
    const key = edgeKey(from, to);
    if (seen.has(key) || from === to) continue;
    seen.add(key);
    if (!positions.has(from) || !positions.has(to)) continue;
    if (!regions.some((r) => r.has(from) && r.has(to))) continue;
    arrows.push({ from, to });
  }
  return { arrows };
}
