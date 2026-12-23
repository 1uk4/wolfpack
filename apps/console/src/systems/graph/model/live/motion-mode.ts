// Mirrors src/core/graph/live/motion-mode.ts (the server settings store's copy); a system may not import core, so keep the two in step.
/**
 * The one motion input of the live map. The graph's Motion setting is `on` (default) or `off`. `off` stops every live movement
 * (wander, orbit, float, trails, launch); state effects (working, loading, needs-you rings) keep running as fades. The setting alone
 * decides: the OS prefers-reduced-motion switch is deliberately ignored. The server settings store uses the core copy and the graph system its own mirror
 * (systems may not import core); keep them in step. Legacy saved values `follow` and `always` migrate to `on`.
 */

export type MotionMode = "on" | "off";

export function sanitizeMotionMode(v: unknown): MotionMode {
  return v === "off" ? "off" : "on";
}

/** Movement is off: only the owner's Motion setting turns it off. */
export function isMotionReduced(mode: MotionMode): boolean {
  return mode === "off";
}
