// Pure routing for the Flow view's edges: an orthogonal path that runs only in the gaps between boxes (the column gaps and the row gaps).
export interface RouteRect { id: string; l: number; r: number; t: number; b: number }
export interface RoutePt { x: number; y: number }
export interface Route { points: RoutePt[]; label: RoutePt; labelAnchor: "middle" }

/** Midpoints of the stretches of [lo, hi] that no interval covers: the free channels between boxes. */
function freeMids(ivs: [number, number][]): number[] {
	const s = [...ivs].sort((a, b) => a[0] - b[0]);
	const out: number[] = [];
	let end = s[0]?.[1] ?? 0;
	for (const [a, b] of s) { if (a > end + 4) out.push((end + a) / 2); end = Math.max(end, b); }
	return out;
}

const crosses = (pts: RoutePt[], r: RouteRect): boolean => {
	for (let i = 1; i < pts.length; i++) {
		const a = pts[i - 1]!, b = pts[i]!;
		if (Math.max(a.x, b.x) > r.l + 0.5 && Math.min(a.x, b.x) < r.r - 0.5 && Math.max(a.y, b.y) > r.t + 0.5 && Math.min(a.y, b.y) < r.b - 0.5) return true;
	}
	return false;
};

/**
 * A path from `from` to `to` that passes through no box (endpoints included, apart from touching their edges), or null when it is a plain
 * forward hop between neighbouring lanes (the caller draws its curve) or no path was found. It leaves a box sideways into a column gap, may run along a row gap, and enters sideways.
 */
export function routeEdge(from: RouteRect, to: RouteRect, nodes: readonly RouteRect[]): Route | null {
	const xs = freeMids(nodes.map((n) => [n.l, n.r]));
	const ys = freeMids(nodes.map((n) => [n.t, n.b]));
	const fwd = to.l >= from.r - 1;
	const sx = fwd ? from.r : from.l, ex = fwd ? to.l : to.r;
	const sy = (from.t + from.b) / 2, ey = (to.t + to.b) / 2;
	const side = (x: number, dir: 1 | -1): number[] => xs.filter((c) => (dir === 1 ? c >= x : c <= x));
	const outS = side(sx, fwd ? 1 : -1), outE = side(ex, fwd ? -1 : 1);
	const cands: RoutePt[][] = [];
	if (sy === ey) cands.push([{ x: sx, y: sy }, { x: ex, y: ey }]);
	for (const a of outS) for (const b of outE) {
		cands.push([{ x: sx, y: sy }, { x: a, y: sy }, { x: a, y: ey }, ...(b === a ? [] : [{ x: b, y: ey }]), { x: ex, y: ey }]);
		for (const c of ys) cands.push([{ x: sx, y: sy }, { x: a, y: sy }, { x: a, y: c }, { x: b, y: c }, { x: b, y: ey }, { x: ex, y: ey }]);
	}
	const len = (p: RoutePt[]): number => p.reduce((n, q, i) => n + (i ? Math.abs(q.x - p[i - 1]!.x) + Math.abs(q.y - p[i - 1]!.y) : 0), 0);
	const clear = cands.filter((p) => nodes.every((n) => !crosses(p, n)) && !crosses(p, from) && !crosses(p, to));
	if (clear.length === 0) return null;
	const points = clear.sort((a, b) => len(a) - len(b) || a.length - b.length)[0]!;
	// A plain hop to the next lane: the caller keeps its curve.
	if (fwd && points.length > 2 && !nodes.some((n) => n.id !== from.id && n.id !== to.id && n.l >= from.r - 1 && n.r <= to.l + 1) && Math.abs(sx - ex) < 2 * (xs[1] ?? 0)) return null;
	let best = 0, at = 1;
	for (let i = 1; i < points.length; i++) { const l = Math.abs(points[i]!.x - points[i - 1]!.x) + Math.abs(points[i]!.y - points[i - 1]!.y); if (l > best) { best = l; at = i; } }
	const a = points[at - 1]!, b = points[at]!;
	const horizontal = a.y === b.y;
	return { points, label: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - (horizontal ? 5 : 0) }, labelAnchor: "middle" };
}
