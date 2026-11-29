/**
 * MEMORY DOT SIZE (pure): the radius of the memory dots that fly from a wolf to Home and orbit there, derived from the wolf icon so the
 * ratio holds at every zoom and on the phone. Drawing lives in components/graph/live/kb-life-draw.ts.
 */

/** A memory dot's radius as a share of the wolf icon's radius. */
export const KB_DOT_RATIO = 0.3;
/** The smallest a dot is drawn, in screen px, so it stays visible when the map is zoomed out. */
export const KB_DOT_MIN_PX = 1.5;

/** Dot radius in world units: `KB_DOT_RATIO` of the wolf icon's world radius (so it scales with the camera like the icon), never under `KB_DOT_MIN_PX` on screen at zoom `k`. */
export function memoryDotRadius(wolfWorldR: number, k: number): number {
	const zoom = k > 0 && Number.isFinite(k) ? k : 1;
	return Math.max(wolfWorldR * KB_DOT_RATIO, KB_DOT_MIN_PX / zoom);
}
