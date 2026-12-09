/**
 * THE WORKSPACE LAYER (pure; work-wolfpack-YP16nuz): the Workspace node `facs:<ws>` and its branch tree `br:ws:<ws>:<branch>` are not part of the graph
 * layout. Like the wolves they float above it on critically damped springs (live-wolf-float.ts) and never push or pull a KB, work or Factory node.
 * The Workspace's goal is a slot beside its Factory; a branch's goal is its parent's position plus its offset in the tree layout (`branchOffsets`).
 * keepApart stops branch dots overlapping. A held node follows the pointer and floats back to its goal on release.
 */
import { seededRandom } from "../seeded-random";
import { balancePoint, floatStep, keepApart, newFloatBody, releaseDrag, type FloatBody, type Pt, type Pull } from "./live-wolf-float";
import type { WsTreeRef } from "./workspace-pull";

/** How far the Workspace sits from its Factory, and one branch step from its parent (world units). */
export const WS_SLOT_DIST = 90;
export const WS_BRANCH_STEP = 40;
/** Branch dots closer than this are pushed apart. */
export const WS_KEEP_APART = 22;
/** How hard an agent pulls the branch it works on, against its parent (1 = the midpoint). */
export const WS_AGENT_WEIGHT = 1;
/** Spring rate (1/s) of the layer; a settled body is under WS_REST_SPEED. */
export const WS_OMEGA = 5;
const WS_REST_SPEED = 0.05;
const WS_REST_DIST = 0.05;

const nameOf = (tree: WsTreeRef): string => tree.id.replace(/^ws:/, "");
const wsNodeOf = (tree: WsTreeRef): string | undefined => tree.members.find((m) => m.startsWith("facs:"));

/** The slot direction of a Workspace around its Factory: seeded by the workspace name, so it is the same on every client. */
export const slotAngle = (name: string): number => seededRandom(`ws-slot:${name}`)() * 2 * Math.PI;

/**
 * The tree layout: each branch's offset from its parent. Children fan out around the parent's outward direction (the Workspace's is its slot
 * angle, a branch's is the direction it was placed in), over an arc that widens with the number of siblings.
 */
export function branchOffsets(tree: WsTreeRef): Map<string, Pt> {
	const root = wsNodeOf(tree);
	const out = new Map<string, Pt>();
	if (!root) return out;
	const kids = new Map<string, string[]>();
	for (const b of tree.branches ?? []) {
		const p = b.parent ?? root;
		const l = kids.get(p);
		if (l) l.push(b.node);
		else kids.set(p, [b.node]);
	}
	const place = (parent: string, outward: number, depth: number): void => {
		const list = kids.get(parent) ?? [];
		if (list.length === 0 || depth > 64) return;
		const arc = Math.min(Math.PI * 1.2, 0.7 * list.length);
		list.forEach((id, i) => {
			const a = list.length === 1 ? outward : outward - arc / 2 + (arc * i) / (list.length - 1);
			out.set(id, { x: Math.cos(a) * WS_BRANCH_STEP, y: Math.sin(a) * WS_BRANCH_STEP });
			place(id, a, depth + 1);
		});
	};
	place(root, slotAngle(nameOf(tree)), 0);
	return out;
}

/**
 * Each node's goal is the balance point (balancePoint, live-wolf-float.ts) of everything that pulls it, nothing else: no repulsion, no outward bias.
 * Idle: its parent's spot plus its tree offset (for the Workspace: the slot beside its Factory), and its ACTIVE children (a worked branch or an
 * ancestor of one). Worked: its parent and its agent(s), so it ends on the segment between them. Idle children pull nothing: they ride their parent.
 * Shallowest first, so a parent's spot is read before its children's. keepApart is a small local spacing among idle dots only.
 */
export function layerGoals(tree: WsTreeRef, factory: Pt, at: (id: string) => Pt | undefined, agents: ReadonlyMap<string, readonly Pt[]> = new Map()): Map<string, Pt> {
	const root = wsNodeOf(tree);
	const goals = new Map<string, Pt>();
	if (!root) return goals;
	const a = slotAngle(nameOf(tree));
	const slot = { x: factory.x + Math.cos(a) * WS_SLOT_DIST, y: factory.y + Math.sin(a) * WS_SLOT_DIST };
	const offsets = branchOffsets(tree);
	const byParent = new Map<string, string[]>();
	const parentOf = new Map<string, string>();
	for (const b of tree.branches ?? []) {
		const p = b.parent ?? root;
		parentOf.set(b.node, p);
		const l = byParent.get(p);
		if (l) l.push(b.node);
		else byParent.set(p, [b.node]);
	}
	const active = new Set<string>();
	for (const [id, ps] of agents) {
		if (ps.length === 0 || (id !== root && !parentOf.has(id))) continue;
		for (let n: string | undefined = id, i = 0; n && i < 64; n = parentOf.get(n), i++) active.add(n);
	}
	const pullsOf = (id: string, anchor: Pt, parentPos: Pt | null): Pull[] => {
		const ag = agents.get(id);
		if (ag && ag.length > 0 && parentPos) {
			return [{ ...parentPos, w: 1 }, { x: ag.reduce((s, p) => s + p.x, 0) / ag.length, y: ag.reduce((s, p) => s + p.y, 0) / ag.length, w: WS_AGENT_WEIGHT }];
		}
		const out: Pull[] = [{ ...anchor, w: 1 }];
		for (const k of byParent.get(id) ?? []) {
			const kp = active.has(k) ? at(k) : undefined;
			if (kp) out.push({ ...kp, w: 1 });
		}
		return out;
	};
	goals.set(root, balancePoint(pullsOf(root, slot, null), slot));
	const worked = new Set<string>();
	const walk = (parent: string, depth: number): void => {
		if (depth > 64) return;
		const pp = at(parent) ?? goals.get(parent);
		if (!pp) return;
		for (const id of byParent.get(parent) ?? []) {
			const o = offsets.get(id) ?? { x: 0, y: 0 };
			const anchor = { x: pp.x + o.x, y: pp.y + o.y };
			if ((agents.get(id)?.length ?? 0) > 0) worked.add(id);
			goals.set(id, balancePoint(pullsOf(id, anchor, pp), anchor));
			walk(id, depth + 1);
		}
	};
	walk(root, 0);
	const ids = [...goals.keys()].filter((id) => id !== root && !worked.has(id));
	const pts = ids.map((id) => ({ ...goals.get(id)! }));
	keepApart(pts, WS_KEEP_APART);
	ids.forEach((id, i) => goals.set(id, pts[i]!));
	return goals;
}

/** The floating bodies of every Workspace layer node. */
export class WorkspaceLayer {
	private bodies = new Map<string, FloatBody>();
	private moving = false;

	pos(id: string): Pt | undefined {
		const b = this.bodies.get(id);
		return b ? { x: b.x, y: b.y } : undefined;
	}
	/** Saved positions (from the saved-positions store): a node with no body yet starts there and floats to its goal, as a wolf does. A (0,0) is an old placeholder, not a position. */
	seed(saved: ReadonlyMap<string, Pt>): void {
		for (const [id, p] of saved) {
			if (this.bodies.has(id) || !(id.startsWith("facs:") || id.startsWith("br:")) || (p.x === 0 && p.y === 0)) continue;
			this.bodies.set(id, newFloatBody(p.x, p.y));
		}
	}
	body(id: string): FloatBody | undefined {
		return this.bodies.get(id);
	}
	/** True while any body is still on its way (the canvas keeps drawing frames). */
	get busy(): boolean {
		return this.moving;
	}

	/**
	 * One frame. `held(id)` is where the pointer holds a node (null when not held). Returns the ids that were just let go (the caller saves them).
	 * `factory(name)` is the Factory's position for that workspace, or null when it has none (the tree then keeps its place).
	 */
	step(trees: readonly WsTreeRef[], factory: (name: string) => Pt | null, held: (id: string) => Pt | null, dt: number, reduced: boolean, agents: ReadonlyMap<string, readonly Pt[]> = new Map()): string[] {
		const released: string[] = [];
		let busy = false;
		for (const tree of trees) {
			const f = factory(nameOf(tree));
			if (!f) continue;
			const goals = layerGoals(tree, f, (id) => this.pos(id), agents);
			for (const [id, g] of goals) {
				let b = this.bodies.get(id);
				if (!b) {
					b = newFloatBody(g.x, g.y);
					this.bodies.set(id, b);
				}
				const h = held(id);
				if (h) {
					b.pinned = true;
					b.x = h.x;
					b.y = h.y;
					b.vx = 0;
					b.vy = 0;
					busy = true;
					continue;
				}
				if (b.pinned) {
					releaseDrag(b);
					released.push(id);
				}
				floatStep(b, g, dt, WS_OMEGA, reduced);
				if (Math.hypot(b.vx, b.vy) > WS_REST_SPEED || Math.hypot(g.x - b.x, g.y - b.y) > WS_REST_DIST) busy = true;
			}
		}
		this.moving = busy;
		return released;
	}
}
