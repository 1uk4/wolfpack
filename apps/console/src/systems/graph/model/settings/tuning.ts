import { BITMAP_OPTIONS, REGION_BLUR_LADDER, REGION_DILATION_LADDER, REGION_EDGE_ALPHA_LADDER, snapToLadder } from "./ladders.ts";

export interface Range {
  min: number;
  max: number;
}

export const CHARGE_RANGE: Range = { min: -480, max: -120 };
export const LINK_STRENGTH_RANGE: Range = { min: 0.25, max: 4 };
export const LINK_DISTANCE_RANGE: Range = { min: 10, max: 160 };
export const GRAVITY_RANGE: Range = { min: 0.03, max: 0.48 };
/** 0 is off; the log slider starts at `min`. */
export const CLUSTER_PULL_RANGE: Range = { min: 0.0225, max: 1 };
export const VELOCITY_DECAY_RANGE: Range = { min: 0.18, max: 0.9 };
export const DEPTH_STRENGTH_RANGE: Range = { min: 0.2, max: 3.2 };
export const DEPTH_SPACING_RANGE: Range = { min: 15, max: 240 };
export const DEPTH_BASE_RADIUS_RANGE: Range = { min: 55, max: 880 };

export type DepthMode = "off" | "vertical" | "radial";

/** Live-sim physics and the hierarchy-depth anchoring (off by default). */
export interface PhysicsTuning {
  chargeStrength: number;
  linkStrength: number;
  linkDistance: number;
  gravity: number;
  clusterPull: number;
  velocityDecay: number;
  depthMode: DepthMode;
  depthStrength: number;
  depthSpacing: number;
  depthBaseRadius: number;
}

export const DEFAULT_PHYSICS_TUNING: PhysicsTuning = {
  chargeStrength: -240,
  linkStrength: 1,
  linkDistance: 40,
  gravity: 0.12,
  clusterPull: 0.15,
  velocityDecay: 0.4,
  depthMode: "off",
  depthStrength: 0.8,
  depthSpacing: 60,
  depthBaseRadius: 220,
};

/** The soft cluster regions behind the nodes. */
export interface RegionTuning {
  dilation: number;
  blur: number;
  bitmap: number;
  edgeAlpha: number;
  enabled: boolean;
}

export const DEFAULT_REGION_TUNING: RegionTuning = { dilation: 20, blur: 40, bitmap: 256, edgeAlpha: 0.2, enabled: true };

function bounded(value: unknown, fallback: number, range: Range): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(value, range.min), range.max) : fallback;
}

function onLadder(value: unknown, fallback: number, ladder: readonly number[]): number {
  return typeof value === "number" && Number.isFinite(value) ? snapToLadder(value, ladder) : fallback;
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

/** Clamp every field into its range; a missing or invalid value takes the default. Never throws. */
export function sanitizePhysicsTuning(input: unknown): PhysicsTuning {
  const r = asRecord(input);
  const d = DEFAULT_PHYSICS_TUNING;
  return {
    chargeStrength: bounded(r.chargeStrength, d.chargeStrength, CHARGE_RANGE),
    linkStrength: bounded(r.linkStrength, d.linkStrength, LINK_STRENGTH_RANGE),
    linkDistance: bounded(r.linkDistance, d.linkDistance, LINK_DISTANCE_RANGE),
    gravity: bounded(r.gravity, d.gravity, GRAVITY_RANGE),
    clusterPull: bounded(r.clusterPull, d.clusterPull, { min: 0, max: CLUSTER_PULL_RANGE.max }),
    velocityDecay: bounded(r.velocityDecay, d.velocityDecay, VELOCITY_DECAY_RANGE),
    depthMode: r.depthMode === "vertical" || r.depthMode === "radial" ? r.depthMode : "off",
    depthStrength: bounded(r.depthStrength, d.depthStrength, DEPTH_STRENGTH_RANGE),
    depthSpacing: bounded(r.depthSpacing, d.depthSpacing, DEPTH_SPACING_RANGE),
    depthBaseRadius: bounded(r.depthBaseRadius, d.depthBaseRadius, DEPTH_BASE_RADIUS_RANGE),
  };
}

/** Snap every field to its ladder; `enabled` is off only for an explicit false. Never throws. */
export function sanitizeRegionTuning(input: unknown): RegionTuning {
  const r = asRecord(input);
  const d = DEFAULT_REGION_TUNING;
  return {
    dilation: onLadder(r.dilation, d.dilation, REGION_DILATION_LADDER),
    blur: onLadder(r.blur, d.blur, REGION_BLUR_LADDER),
    bitmap: onLadder(r.bitmap, d.bitmap, BITMAP_OPTIONS),
    edgeAlpha: onLadder(r.edgeAlpha, d.edgeAlpha, REGION_EDGE_ALPHA_LADDER),
    enabled: r.enabled !== false,
  };
}
