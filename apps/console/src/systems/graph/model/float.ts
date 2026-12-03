/**
 * Floating wolves (pure). A home wolf is not fixed: everything it is connected to pulls it with a weight per link (the den, its feature
 * wolves, the graph nodes it touched) and it settles toward the weighted middle of those pulls on a critically damped spring. A grabbed
 * wolf is pinned to the pointer; on release the forces resume from where it was dropped. A feature wolf (a thread bound to a work item)
 * is pinned on its work node. Saved positions use stable ids (`home:<wolf>`, `feature:<workId>`).
 */
import type { PackGraph } from "@wolfpack/protocol";

export interface Pt { x: number; y: number }
export interface Pull extends Pt { w: number }
/** A floating body: position, velocity (world per second) and whether the pointer holds it. */
export interface FloatBody { x: number; y: number; vx: number; vy: number; pinned: boolean }

export const newFloatBody = (x: number, y: number): FloatBody => ({ x, y, vx: 0, vy: 0, pinned: false });

/** Pull weights per link kind. */
export interface PullWeights { den: number; feature: number; target: number }
export const PULL_WEIGHTS: PullWeights = { den: 1, feature: 0.5, target: 0.5 };
/** Spring rate (1/s), least distance kept from the den and between wolves (world px). */
export const FLOAT_OMEGA = 1.4;
export const KEEP_DEN_PX = 60;
export const KEEP_APART_PX = 40;

/** The weighted middle of the pulls; `fallback` when nothing pulls. */
export function balancePoint(pulls: readonly Pull[], fallback: Pt): Pt {
	let sx = 0;
	let sy = 0;
	let sw = 0;
	for (const p of pulls) {
		if (!(p.w > 0)) continue;
		sx += p.x * p.w;
		sy += p.y * p.w;
		sw += p.w;
	}
	return sw > 0 ? { x: sx / sw, y: sy / sw } : { x: fallback.x, y: fallback.y };
}

/** One frame toward `goal` on a critically damped spring. Pinned bodies stay put; reduced motion snaps. */
export function floatStep(b: FloatBody, goal: Pt, dt: number, omega: number, reduced: boolean): void {
	if (b.pinned) return;
	if (reduced) {
		b.x = goal.x;
		b.y = goal.y;
		b.vx = 0;
		b.vy = 0;
		return;
	}
	const d = Math.min(Math.max(dt, 0), 0.1);
	b.vx += (omega * omega * (goal.x - b.x) - 2 * omega * b.vx) * d;
	b.vy += (omega * omega * (goal.y - b.y) - 2 * omega * b.vy) * d;
	b.x += b.vx * d;
	b.y += b.vy * d;
}

/** The pointer lets go: the body floats on from where it was dropped. */
export function releaseDrag(b: FloatBody): void {
	b.pinned = false;
	b.vx = 0;
	b.vy = 0;
}

/** `p` pushed out radially to at least `minDist` from `c` (a point on `c` goes out to the right). */
export function keepClear(p: Pt, c: Pt, minDist: number): Pt {
	const dx = p.x - c.x;
	const dy = p.y - c.y;
	const d = Math.hypot(dx, dy);
	if (d >= minDist) return { x: p.x, y: p.y };
	if (d < 1e-6) return { x: c.x + minDist, y: c.y };
	return { x: c.x + (dx / d) * minDist, y: c.y + (dy / d) * minDist };
}

/** Pairs closer than `minDist` are pushed apart evenly (in place). */
export function keepApart(pts: Pt[], minDist: number): void {
	for (let i = 0; i < pts.length; i++) {
		for (let j = i + 1; j < pts.length; j++) {
			const a = pts[i]!;
			const b = pts[j]!;
			const dx = b.x - a.x;
			const dy = b.y - a.y;
			const d = Math.hypot(dx, dy);
			if (d >= minDist) continue;
			const ux = d < 1e-6 ? 1 : dx / d;
			const uy = d < 1e-6 ? 0 : dy / d;
			const push = (minDist - d) / 2;
			a.x -= ux * push;
			a.y -= uy * push;
			b.x += ux * push;
			b.y += uy * push;
		}
	}
}

/** Saved-position ids: the home wolf by name, a feature wolf by its work id. */
export const wolfSaveId = (wolf: string): string => `home:${wolf}`;
export const featureSaveId = (workId: string): string => `feature:${workId}`;

export interface WolfGoals {
	/** Thread node id to the work node position it is pinned on. */
	pinned: Map<string, Pt>;
	/** Wolf node id to the weighted middle of its pulls. */
	home: Map<string, Pt>;
}

/**
 * Where each wolf of the graph wants to be. `at` holds the positions of the fixed nodes (by node id). A thread bound to a work item is a
 * feature wolf: pinned on that work node. A home wolf is pulled by the den, by its bound feature wolves and by the entries it reads or writes.
 */
export function wolfGoals(graph: PackGraph, at: ReadonlyMap<string, Pt>, den: Pt, w: PullWeights = PULL_WEIGHTS): WolfGoals {
	const pinned = new Map<string, Pt>();
	for (const e of graph.edges) {
		if (e.kind !== "bound-to") continue;
		const p = at.get(e.to);
		if (p) pinned.set(e.from, p);
	}
	const home = new Map<string, Pt>();
	for (const n of graph.nodes) {
		if (n.kind !== "wolf") continue;
		const pulls: Pull[] = [{ ...den, w: w.den }];
		for (const e of graph.edges) {
			if (e.from !== n.id) continue;
			if (e.kind === "runs") {
				const p = pinned.get(e.to);
				if (p) pulls.push({ ...p, w: w.feature });
			} else if (e.kind === "reads" || e.kind === "writes") {
				const p = at.get(e.to);
				if (p) pulls.push({ ...p, w: w.target });
			}
		}
		home.set(n.id, balancePoint(pulls, den));
	}
	return { pinned, home };
}
