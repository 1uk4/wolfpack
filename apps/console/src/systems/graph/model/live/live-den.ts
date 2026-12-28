/**
 * THE WOLF STATE MACHINE (pure): resting -> working -> lingering -> returning -> resting (work-wolfpack-LX5JYDd, concept frames/polish p-den).
 * An event sends the wolf along waypoints (one leg to the target) at the pace; it settles
 * at the target (lingering). It returns to its resting spot `returnAfterEventSec` after its last event, or `returnAfterIdleSec`
 * after its thread went idle; never while it has a needs-you question. Times are wall ms, motion is dt seconds.
 */
import { floatStep } from "./live-wolf-float";
import type { LiveTuning } from "./live-tuning";

export interface Pt {
  x: number;
  y: number;
}
type WolfPhase = "resting" | "working" | "lingering" | "returning";
export interface WolfMotion {
  phase: WolfPhase;
  x: number;
  y: number;
  path: Pt[];
  len: number;
  pr: number;
  /** Waypoints back (the trip's, reversed, without the target). */
  back: Pt[];
  lastEventAt: number;
  /** When the wolf's threads and subagents went idle (null while any is working). */
  idleSince: number | null;
  arrivedAt?: number;
  /** Floating: the velocity while resting (the spring glide) and whether the pointer holds the wolf. */
  vx: number;
  vy: number;
  pinned: boolean;
}
export interface WolfCtx {
  /** The wolf's resting slot now (moves with the orbit). */
  rest: Pt;
  needsYou: boolean;
  /** Any thread active or subagent running. */
  working: boolean;
  reduced: boolean;
  tuning: LiveTuning;
}

export const newMotion = (x: number, y: number): WolfMotion => ({
  phase: "resting",
  x,
  y,
  path: [],
  len: 0,
  pr: 0,
  back: [],
  lastEventAt: 0,
  idleSince: null,
  vx: 0,
  vy: 0,
  pinned: false,
});

const lengthOf = (p: readonly Pt[]): number => {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += Math.hypot(p[i]!.x - p[i - 1]!.x, p[i]!.y - p[i - 1]!.y);
  return s;
};
function pointAt(p: readonly Pt[], d: number, out: Pt): Pt {
  for (let i = 1; i < p.length; i++) {
    const l = Math.hypot(p[i]!.x - p[i - 1]!.x, p[i]!.y - p[i - 1]!.y);
    if (d <= l || i === p.length - 1) {
      const f = l > 0 ? Math.min(1, d / l) : 1;
      out.x = p[i - 1]!.x + (p[i]!.x - p[i - 1]!.x) * f;
      out.y = p[i - 1]!.y + (p[i]!.y - p[i - 1]!.y) * f;
      return out;
    }
    d -= l;
  }
  out.x = p[0]!.x;
  out.y = p[0]!.y;
  return out;
}
const smoother = (e: number): number => e * e * e * (e * (e * 6 - 15) + 10);

/** An event: travel from where the wolf is along `via` (the last point is the target); the clocks restart. */
export function wolfEvent(m: WolfMotion, now: number, via: readonly Pt[]): void {
  if (via.length === 0) return;
  m.path = [{ x: m.x, y: m.y }, ...via];
  m.len = lengthOf(m.path);
  m.pr = 0;
  m.back = via.slice(0, -1).reverse();
  m.lastEventAt = now;
  m.idleSince = null;
  m.arrivedAt = undefined;
  m.phase = "working";
}

/** Where a resting wolf of `n` sits (index `i` in name order): evenly round the layout `centre`, slowly orbiting, breathing; offline a little further out. `m` = world per ref px, `tSec` = clock. */
export function restSlot(i: number, n: number, tSec: number, online: boolean, centre: Pt, m: number, t: LiveTuning, reduced = false): Pt {
  const a = -Math.PI / 2 + (Math.PI * 2 * i) / Math.max(1, n) + (reduced ? 0 : tSec * t.restOrbitRadPerSec * (online ? 1 : 0.5));
  const r = (t.restRadiusPx + (online ? 0 : t.restOfflineExtraPx) + (reduced ? 0 : t.restBreathPx * Math.sin(tSec * t.restBreathRadPerSec))) * m;
  return { x: centre.x + Math.cos(a) * r, y: centre.y + Math.sin(a) * r };
}

/** Whether the return is due (never while a question waits). */
function returnDue(m: WolfMotion, now: number, c: WolfCtx): boolean {
  if (c.needsYou) return false;
  if (now >= m.lastEventAt + c.tuning.returnAfterEventSec * 1000) return true;
  return m.idleSince !== null && now >= m.idleSince + c.tuning.returnAfterIdleSec * 1000;
}

const tmp: Pt = { x: 0, y: 0 };
/** Advance one frame. Mutates `m` (x, y, phase). */
export function wolfStep(m: WolfMotion, now: number, dtSec: number, c: WolfCtx): void {
  const dt = Math.min(Math.max(dtSec, 0), 0.25);
  if (c.working) m.idleSince = null;
  else if (m.idleSince === null) m.idleSince = now;
  if (m.pinned) return; // grabbed: the pointer holds it
  if (m.phase === "working" || m.phase === "returning") {
    const speedCap = c.tuning.maxWolfSpeedPx / 1.875; // the eased path peaks at 1.875x its mean speed
    m.pr += c.reduced ? 1 : dt * Math.min(1 / c.tuning.paceSec, speedCap / Math.max(m.len, 1));
    const e = Math.min(1, m.pr);
    pointAt(m.path, smoother(e) * m.len, tmp);
    m.x = tmp.x;
    m.y = tmp.y;
    if (e >= 1) {
      if (m.phase === "working") {
        m.phase = "lingering";
        m.arrivedAt = now;
      } else m.phase = "resting";
    }
    return;
  }
  if (m.phase === "lingering") {
    if (returnDue(m, now, c)) {
      m.path = [{ x: m.x, y: m.y }, ...m.back, c.rest];
      m.len = lengthOf(m.path);
      m.pr = 0;
      m.phase = "returning";
      m.arrivedAt = undefined;
    }
    return;
  }
  // Resting: the wolf floats toward the balance of its pulls (`rest`) on a critically damped spring; a grabbed wolf holds still.
  floatStep(m, c.rest, dt, c.tuning.floatOmega, c.reduced);
}
