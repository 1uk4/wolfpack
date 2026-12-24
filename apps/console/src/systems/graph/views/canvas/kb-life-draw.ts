/**
 * KB LIFE drawing (world coordinates, camera applied, like the rest of the overlay): buffer rings around the wolves, gathered topic dots,
 * flights to the curator mark, the curator's shimmer, and the results (a new node / a pulse on the entry / a fade at the curator).
 * Pure function of (KbLife, clock): all state lives in src/core/graph/live/kb-life.ts. Sizes are screen px (divided by the zoom k).
 * The curator is a small mark near the KB domains (the hub has no node on the map): the middle of the domain nodes seen, eased toward
 * the graph centre, so it never sits on a domain.
 */
import {
  curatorBusy,
  displayFill,
  KB_FILL_EASE_MS,
  KB_NERVE_GLOW_MS,
  KB_NERVE_MS,
  kbHoverText,
  kbNerveState,
  kbVisualOf,
  topicsOf,
  type KbPulse,
  type KbFlight,
  type KbLife,
  type KbResult,
} from "../../model/live/kb-life";
import { memoryDotRadius } from "../../model/live/kb-dot-size";
import { nerveHead, nervePath, nerveTrail } from "../../model/live/kb-nerve";
import { rgba } from "../../model/live/live-effects";
import { drawGraduatedMark, drawOrbitOverflow, flightWorkPos, orbitOverflow, workFlightPos } from "./kb-orbit";
import { LIVE_TUNING } from "../../model/live/live-tuning";
import { wolfOrbitPos, type OrbitBody } from "../../model/live/wolf-orbit";

/** The overlay unit (live-overlay OVERLAY_UNIT), duplicated to avoid a circular import. */
const KB_UNIT = 0.55;

export interface Pt {
  x: number;
  y: number;
}
export interface KbDrawHost {
  nodePos(id: string): Pt | null;
  hasNode(id: string): boolean;
  nodeColor(id: string): string | undefined;
  center(): Pt;
  /** The tree edges (either direction), for the nerve path. Absent: the nerve is a dot at the entry. */
  edgesOf?(): readonly { from: string; to: string }[];
  colors: { node: string; label: string; hoverText: string };
  fontFamily: string;
}
/** What the log hovers or selects: a flying topic and / or the curator mark. */
export interface KbFocus {
  topicId?: string;
  curator?: boolean;
}
/** A lit entry or a mote in flight the pointer can hover: world position, pick radius (world units) and the one-line summary. */
export interface KbHoverTarget {
  key: string;
  x: number;
  y: number;
  r: number;
  text: string;
}
export interface KbWolfBody {
  x: number;
  y: number;
  r: number;
  color: string;
  alpha: number;
}

const KB_LIT_S = KB_NERVE_GLOW_MS / 1000;
const AMBER = "#ffd166";
const smooth = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** The curator IS Home: its position is the graph centre the wolves orbit. */
function curatorPos(_kb: KbLife, host: KbDrawHost, home?: Pt): Pt {
  return home ?? host.center();
}

/** Where a result lands: the entry's node, else its section, else its domain; null when the map has none of them. */
function resultPos(host: KbDrawHost, r: KbResult | undefined, domain?: string): Pt | null {
  const ids = [r?.entryId ? `ent:${r.entryId}` : "", r?.section ? `sec:${r.section}` : "", (r?.domain ?? domain) ? `dom:${r?.domain ?? domain}` : ""];
  for (const id of ids) if (id && host.hasNode(id)) return host.nodePos(id);
  return null;
}

/** The domain node a filed entry flies to first. */
function domainPos(host: KbDrawHost, domain: string | undefined): Pt | null {
  return domain && host.hasNode(`dom:${domain}`) ? host.nodePos(`dom:${domain}`) : null;
}

/** The nerve path's node ids on the map, cached per pulse and edge list (the graph is the same for the pulse's whole life). */
const nerveCache = new WeakMap<object, Map<string, string[]>>();
function nerveIds(host: KbDrawHost, pl: KbPulse): string[] {
  const edges = host.edgesOf?.();
  if (!edges || !pl.domain) return [];
  let per = nerveCache.get(edges);
  if (!per) nerveCache.set(edges, (per = new Map()));
  let ids = per.get(pl.id);
  if (!ids) {
    if (per.size > 200) per.clear();
    per.set(
      pl.id,
      (ids = nervePath(edges, `dom:${pl.domain}`, pl.section ? `sec:${pl.section}` : undefined, pl.entryId ? `ent:${pl.entryId}` : undefined, pl.sectionPath)),
    );
    const gap = ids.findIndex((id) => !host.hasNode(id)); // a node missing from the map ends the pulse there: no straight hop across the gap
    if (gap >= 0) per.set(pl.id, (ids = ids.slice(0, gap)));
  }
  return ids;
}

/** The inner ring round Home (kbRingPx, scaled by the overlay unit m): items circle Home here until the curator files them. */
function slotPos(cur: Pt, slot: number, wall: number, reduced: boolean, m: number): Pt {
  const a = slot * 2.4 + (reduced ? 0 : wall / 4000);
  const r = LIVE_TUNING.kbRingPx * m;
  return { x: cur.x + Math.cos(a) * r, y: cur.y + Math.sin(a) * r };
}

/** How long a new memory item takes to travel from its wolf out to its orbit (ms). */
export const ITEM_TRAVEL_MS = 900;

/** A memory item's place: born at its wolf, eased out to its orbit round that wolf over ITEM_TRAVEL_MS, then circling it. Reduced motion: on the orbit at once. */
export function itemPos(body: OrbitBody, slot: number, born: number, wall: number, k: number, reduced: boolean): Pt {
  const ring = wolfOrbitPos(body, slot, wall, reduced, k);
  if (reduced) return ring;
  const t = smooth((wall - born) / ITEM_TRAVEL_MS);
  return { x: lerp(body.x, ring.x, t), y: lerp(body.y, ring.y, t) };
}

export function drawKbLife(
  ctx: CanvasRenderingContext2D,
  kb: KbLife,
  host: KbDrawHost,
  wolfOf: (name: string) => KbWolfBody | undefined,
  k: number,
  wall: number,
  reduced: boolean,
  focus: KbFocus | null,
  m = KB_UNIT,
  targets?: KbHoverTarget[],
  home?: Pt,
): void {
  const cur = curatorPos(kb, host, home);
  const view = viewOf(ctx) ?? undefined;
  const busy = curatorBusy(kb);
  const hasLife = Object.keys(kb.wolves).length > 0 || kb.flights.length > 0 || kb.pulses.length > 0 || Object.keys(kb.curator).length > 0;
  if (!hasLife) return;
  ctx.save();
  ctx.lineCap = "round";

  let shown = 0;
  // Buffer rings: a thin arc around each wolf, fill = tokens / capacity, easing when it changes.
  for (const [name, w] of Object.entries(kb.wolves)) {
    const b = wolfOf(name);
    if (!b) continue;
    const rr = b.r + 5 / k;
    ctx.globalAlpha = b.alpha;
    ctx.lineWidth = 2.2 / k;
    ctx.strokeStyle = rgba(b.color, 0.18);
    ctx.beginPath();
    ctx.arc(b.x, b.y, rr, 0, Math.PI * 2);
    ctx.stroke();
    const f = displayFill(w, wall);
    if (f > 0.004) {
      ctx.strokeStyle = rgba(b.color, 0.9);
      ctx.beginPath();
      ctx.arc(b.x, b.y, rr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, f));
      ctx.stroke();
    }
    // Consolidate: the ring drains into the topic dots (a short bright flash while it empties).
    if (!reduced && w.fill === 0 && wall - w.changedAt < KB_FILL_EASE_MS && w.prevFill > 0) {
      ctx.strokeStyle = rgba(b.color, 0.5 * (1 - (wall - w.changedAt) / KB_FILL_EASE_MS));
      ctx.beginPath();
      ctx.arc(b.x, b.y, rr + 2 / k, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // Topic dots orbit their own wolf (about kbMaxItems visible), in the wolf's colour.
    const topics = topicsOf(kb, name);
    topics.forEach((t, i) => {
      // Born at the wolf and eased out to its orbit; items past the cap wait beside their wolf.
      const p = shown >= LIVE_TUNING.kbMaxItems ? beside(b, i, k) : itemPos(b, t.slot, t.born, wall, k, reduced);
      if (shown < LIVE_TUNING.kbMaxItems) shown++;
      const grow = reduced ? smooth((wall - t.born) / 400) : 1;
      ctx.fillStyle = rgba(b.color, 0.85 * b.alpha);
      ctx.beginPath();
      ctx.arc(p.x, p.y, memoryDotRadius(b.r, k) * grow, 0, Math.PI * 2);
      ctx.fill();
      if (focus?.topicId === t.id) ring(ctx, p, 7 / k, host.colors.hoverText, k);
    });
  }

  // Home is the curator: no mark of its own, just the amber shimmer round the Home disc while it works.
  const hr = LIVE_TUNING.denRadiusPx * m;
  if (busy) {
    const a = reduced ? 0 : wall / 420;
    ctx.lineWidth = 2 / k;
    ctx.strokeStyle = rgba(AMBER, 0.9);
    ctx.beginPath();
    ctx.arc(cur.x, cur.y, hr + 3 / k, a, a + (reduced ? Math.PI * 2 : 1.7));
    ctx.stroke();
    if (!reduced) {
      const g = 0.5 + 0.5 * Math.sin(wall / 260);
      ctx.fillStyle = rgba(AMBER, 0.08 + 0.1 * g);
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, hr + (6 + 4 * g) / k, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (focus?.curator) ring(ctx, cur, hr + 8 / k, host.colors.hoverText, k);

  // Flights.
  const queuedIdx = new Map<string, number>();
  for (const f of kb.flights) {
    const body = f.wolf ? wolfOf(f.wolf) : undefined;
    const color = body?.color ?? host.nodeColor(`dom:${f.domain ?? f.result?.domain ?? ""}`) ?? host.colors.node;
    let idx = 0;
    if (f.stage === "queued") {
      idx = (queuedIdx.get(f.wolf) ?? 0) + topicsOf(kb, f.wolf).length;
      queuedIdx.set(f.wolf, (queuedIdx.get(f.wolf) ?? 0) + 1);
    }
    const wp = f.workItem ? flightWorkPos(host, f) : null; // work-record save: ends at the feature's node; graduation: starts there
    const start = f.graduated && wp ? wp : body ? beside(body, idx, k) : cur;
    const p =
      f.kind === "work" && wp
        ? workFlightPos(f, start, wp, wall)
        : flightPos(f, start, cur, domainPos(host, f.result?.domain ?? f.domain) ?? resultPos(host, f.result, f.domain), wall, k, reduced, m, view, body);
    if ((f.stage !== "queued" || f.born !== undefined) && f.stage !== "fade" && shown++ >= LIVE_TUNING.kbMaxItems) continue;
    const alpha = f.stage === "fade" ? 1 - smooth((wall - f.at) / Math.max(1, f.endAt - f.at)) : 1;
    const r = memoryDotRadius(body?.r ?? (LIVE_TUNING.homePx / 2) * m, k); // a share of the wolf icon's size, like the topic dots
    drawFlightDot(ctx, p, r, color, alpha, reduced);
    if (f.graduated) drawGraduatedMark(ctx, p, k, color);
    if (focus?.topicId === f.id) ring(ctx, p, 9 / k, host.colors.hoverText, k);
    if (targets && f.stage !== "queued")
      targets.push({
        key: "kbf:" + f.id,
        x: p.x,
        y: p.y,
        r: 8 / k,
        text: kbHoverText({
          title: f.result?.title ?? "Memory item",
          outcome: f.result?.outcome ?? "in flight",
          ...((f.result?.domain ?? f.domain) ? { domain: (f.result?.domain ?? f.domain)! } : {}),
          ...(f.result?.sectionTitle ? { sectionTitle: f.result.sectionTitle } : {}),
        }),
      });
  }
  drawOrbitOverflow(
    ctx,
    cur,
    orbitOverflow(kb.flights.filter((f) => f.kind !== "work" && !f.result).length, LIVE_TUNING.kbMaxItems),
    k,
    hr,
    host.colors.label,
    host.fontFamily,
  );

  // Results: the filed entry's nerve. A pulse runs down the tree edges (domain, section(s), entry), the path stays lit, then a ring at the entry.
  for (const pl of kb.pulses) {
    const color = host.nodeColor(`dom:${pl.domain ?? ""}`) ?? host.colors.node;
    const pts = nerveIds(host, pl)
      .map((id) => host.nodePos(id))
      .filter((q): q is Pt => !!q);
    const end =
      pts[pts.length - 1] ??
      resultPos(host, { outcome: pl.kind, ...(pl.section ? { section: pl.section } : {}), ...(pl.domain ? { domain: pl.domain } : {}) }, pl.domain);
    if (!end) continue;
    const st = kbNerveState(pl, wall, reduced);
    if (st.phase === "done") continue;
    drawPulseFx(ctx, pl, pts, end, color, st, k, reduced, !pl.entryId || !host.hasNode(`ent:${pl.entryId}`));
    if (targets && st.phase !== "run")
      targets.push({
        key: "kbp:" + pl.id,
        x: end.x,
        y: end.y,
        r: 11 / k,
        text: kbHoverText({
          ...(pl.title ? { title: pl.title } : {}),
          outcome: pl.outcome ?? pl.kind,
          ...(pl.domain ? { domain: pl.domain } : {}),
          ...(pl.sectionTitle ? { sectionTitle: pl.sectionTitle } : {}),
        }),
      });
  }
  ctx.restore();
}

/** A flight dot: soft glow (not under reduced motion) and the filled dot, in `color` at `alpha`. Shared by live flights and replay dots. */
export function drawFlightDot(ctx: CanvasRenderingContext2D, p: Pt, r: number, color: string, alpha: number, reduced: boolean): void {
  if (!reduced) {
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 3);
    g.addColorStop(0, rgba(color, 0.5 * alpha));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = rgba(color, alpha);
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** Phase lengths (ms) of a replay fire; live's own are the KB_* constants. */
export interface ReplayTiming {
  travel: number;
  nerve: number;
  glow: number;
  pulse: number;
  /** the lit path eases out over this last part of `glow` (live: 1000) */ fade: number;
}

/** Where a replay fire is `elapsed` ms in: the dot's eased progress to the domain node (null with no dot, once it arrived, or under reduced motion) and the nerve state live uses (run, lit, done: replay has no closing ring phase, its ring is drawn inside the lit phase, see drawPulseFx `arrivalRingMs`). */
export function replayFireAt(
  elapsed: number,
  reduced: boolean,
  hasDot: boolean,
  tm: ReplayTiming,
): { travel: number | null; st: { phase: "run" | "lit" | "ring" | "done"; t: number } } {
  const lead = hasDot && !reduced ? tm.travel : 0;
  return {
    travel: lead > 0 && elapsed < lead ? smooth(Math.max(0, elapsed) / lead) : null,
    st: kbNerveState({ at: lead }, elapsed, reduced, { ...tm, pulse: 0 }),
  };
}

/** A filed entry's nerve (path run, lit path, temp dot, rings, retire ghost) at nerve state `st`. Shared by live pulses and replay fires; `end` is the entry's place. */
export function drawPulseFx(
  ctx: CanvasRenderingContext2D,
  pl: Pick<KbPulse, "kind" | "outcome">,
  pts: readonly Pt[],
  end: Pt,
  color: string,
  st: { phase: "run" | "lit" | "ring" | "done"; t: number },
  k: number,
  reduced: boolean,
  entryMissing: boolean,
  fadeMs = 1000,
  glowMs = KB_NERVE_GLOW_MS,
  arrivalRingMs = 0,
): void {
  if (pts.length > 1 && st.phase !== "ring") {
    // reduced motion: the whole path fades in and out; otherwise the head runs, then the path stays lit (easing out over the last second)
    const glow = reduced ? Math.sin(Math.PI * st.t) : st.phase === "run" ? 1 : Math.min(1, ((1 - st.t) * glowMs) / fadeMs);
    const lit = st.phase === "run" ? nerveTrail(pts, st.t, 1) : pts;
    ctx.lineJoin = "round";
    ctx.lineWidth = 2.6 / k;
    ctx.strokeStyle = rgba(color, 0.75 * glow);
    ctx.beginPath();
    lit.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.stroke();
    if (st.phase === "run") {
      const h = nerveHead(pts, st.t);
      ctx.fillStyle = rgba("#ffffff", 0.95);
      ctx.beginPath();
      ctx.arc(h.x, h.y, 3.4 / k, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (entryMissing && pl.kind === "create" && st.phase !== "run") {
    // the map has no node for it yet (the graph refreshes later): a temporary dot stands for it at the end of the path
    ctx.fillStyle = rgba(color, 0.9);
    ctx.beginPath();
    ctx.arc(end.x + 10 / k, end.y - 8 / k, 3.6 / k, 0, Math.PI * 2);
    ctx.fill();
  }
  if (st.phase === "lit" && kbVisualOf(pl.outcome ?? pl.kind) === "ring") {
    // an updated / merged entry: a ring pulses out from it again and again while its path is lit (reduced motion: one static ring)
    const u = reduced ? 0.3 : ((st.t * glowMs) / 1000 / 1.6) % 1;
    ctx.lineWidth = 1.6 / k;
    ctx.strokeStyle = rgba(color, 0.85 * (1 - u));
    ctx.beginPath();
    ctx.arc(end.x, end.y, (6 + u * 14) / k, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (pl.kind === "retire" && st.phase !== "run") {
    // a retired entry becomes a dashed ghost of itself that fades out (reduced motion: static, fading over the same time)
    const left = st.phase === "lit" ? 1 - st.t : 0;
    ctx.save();
    ctx.setLineDash([3 / k, 3 / k]);
    ctx.lineWidth = 1.6 / k;
    ctx.strokeStyle = rgba(color, 0.9 * left);
    ctx.fillStyle = rgba(color, 0.12 * left);
    ctx.beginPath();
    ctx.arc(end.x, end.y, 7 / k, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  if (arrivalRingMs > 0 && st.phase === "lit" && pl.kind !== "retire" && st.t * glowMs < arrivalRingMs) {
    // replay: the ring at the entry plays as the nerve head arrives, over the lit path, and is gone before the path fades
    const u = reduced ? 0.4 : (st.t * glowMs) / arrivalRingMs;
    ctx.lineWidth = 1.6 / k;
    ctx.strokeStyle = rgba(color, 0.8 * (1 - u));
    ctx.beginPath();
    ctx.arc(end.x, end.y, (6 + u * 18) / k, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (st.phase === "ring" && pl.kind !== "retire") {
    const u = reduced ? 0.4 : st.t;
    ctx.lineWidth = 1.6 / k;
    ctx.strokeStyle = rgba(color, 0.8 * (1 - u));
    ctx.beginPath();
    ctx.arc(end.x, end.y, (6 + u * 18) / k, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function beside(b: KbWolfBody, i: number, k: number): Pt {
  const a = 0.35 + i * 0.5;
  const d = b.r + 18 / k;
  return { x: b.x + Math.cos(a) * d, y: b.y + Math.sin(a) * d };
}

function ring(ctx: CanvasRenderingContext2D, p: Pt, r: number, color: string, k: number): void {
  ctx.lineWidth = 1.5 / k;
  ctx.strokeStyle = rgba(color, 0.85);
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.stroke();
}

/** The visible part of the map in world coordinates. */
export interface WorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The world rectangle the canvas shows under its current transform (null when the transform cannot be inverted). */
function viewOf(ctx: CanvasRenderingContext2D): WorldRect | null {
  try {
    const inv = ctx.getTransform().inverse();
    const a = inv.transformPoint({ x: 0, y: 0 });
    const b = inv.transformPoint({ x: ctx.canvas.width, y: ctx.canvas.height });
    return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
  } catch {
    return null;
  }
}

/** A travelling dot's place at eased progress `t` (0..1) from `start` to `to`: a straight lerp bowed sideways (no bow under reduced motion). Live's flights and replay's dots both use it. */
export function travelPos(start: Pt, to: Pt, t: number, k: number, reduced: boolean): Pt {
  const dx = to.x - start.x;
  const dy = to.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  const bow = reduced ? 0 : (Math.sin(Math.PI * t) * 28) / k;
  return { x: lerp(start.x, to.x, t) - (dy / len) * bow, y: lerp(start.y, to.y, t) + (dx / len) * bow };
}

/** Where a flight is at `wall` (exported for the draw tests). With its wolf's `body` the flight starts on that wolf's orbit and flies to the curator from there; without one it uses the ring round the curator. */
export function flightPos(
  f: KbFlight,
  start: Pt,
  cur: Pt,
  target: Pt | null,
  wall: number,
  k: number,
  reduced: boolean,
  m = KB_UNIT,
  view?: WorldRect,
  body?: OrbitBody,
): Pt {
  const slot = body ? wolfOrbitPos(body, f.slot, wall, reduced, k) : slotPos(cur, f.slot, wall, reduced, m);
  // A flight made from a topic dot carries on from the dot's place (no second trip from the wolf).
  if (f.born !== undefined && (f.stage === "queued" || f.stage === "travel")) return body ? itemPos(body, f.slot, f.born, wall, k, reduced) : slot;
  switch (f.stage) {
    case "queued":
      return start;
    case "travel": {
      const t = smooth((wall - f.at) / Math.max(1, f.endAt - f.at));
      return body ? travelPos(slot, cur, t, k, reduced) : travelPos(start, slot, t, k, reduced);
    }
    case "place": {
      const to = target ?? { x: cur.x + 40 / k, y: cur.y - 30 / k };
      const t = smooth((wall - f.at) / Math.max(1, f.endAt - f.at));
      const base = body ? cur : slot;
      // Home off screen: the entry enters from the screen edge nearest Home.
      const from = view ? { x: Math.min(view.maxX, Math.max(view.minX, base.x)), y: Math.min(view.maxY, Math.max(view.minY, base.y)) } : base;
      return { x: lerp(from.x, to.x, t), y: lerp(from.y, to.y, t) };
    }
    default:
      return slot;
  }
}
