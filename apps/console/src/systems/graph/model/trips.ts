import type { Pt } from "./float.ts";

/**
 * Where a wolf settles at `target` (world): `badgeR + nodeR + gap` screen px away, on the side facing `from` (where it came from), so it
 * never covers the node. Arriving from the node itself falls back to straight up. `k` = screen px per world unit; radii are screen px.
 */
export function parkingSpot(target: Pt, from: Pt, nodeRPx: number, badgeRPx: number, gapPx: number, k: number): Pt {
	const d = (nodeRPx + badgeRPx + gapPx) / k;
	let dx = from.x - target.x;
	let dy = from.y - target.y;
	const len = Math.hypot(dx, dy);
	if (len < 1e-9) [dx, dy] = [0, -1];
	else [dx, dy] = [dx / len, dy / len];
	return { x: target.x + dx * d, y: target.y + dy * d };
}

/** A wolf's trip to a target: ONE leg from where it is to the spot beside the target. No domain or other stops; the way home is the same line. */
export function directTrip(target: Pt, from: Pt, nodeRPx: number, badgeRPx: number, gapPx: number, k: number): Pt[] {
	return [parkingSpot(target, from, nodeRPx, badgeRPx, gapPx, k)];
}
