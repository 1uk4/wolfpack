/**
 * The graph map renderer (facade): one canvas, one rAF loop, drawn from plain data.
 *
 * It owns the data, the draw layers and the public API the graph view and the live layer call. The camera, the physics, the frame loop,
 * the pointer input and the region bitmap live in their own modules (camera-engine, sim-driver, frame-loop, pointer-input, region-bitmap);
 * this class hands each its small state object and never lets them reach the class privates.
 *
 * Inputs are world-space positions and a draw style per node (fill colour, size, disc or ring, dimmed), edges, clusters and settings.
 * The first layout and the filtering happen OUTSIDE, in the React view; this module only runs the live physics.
 * Layer order: group bubbles, region bitmap, edges, nodes, dependency layer, hover glow, pulses (all cached offscreen as the base),
 * then the live overlay, then the labels.
 */
import { buildDepDrawList, type DepArrow, type DepRouteSelection } from "../../model/dep-draw-list.ts";
import { DEP_COLORS, DEP_STYLE, ROUTE_DONE_COLOR } from "../../model/dep-palette.ts";
import { edgeStrokeWidth } from "../../model/graph-style.ts";
import { LIVE_TUNING } from "../../model/live/live-tuning.ts";
import { WorkspaceLayer } from "../../model/live/workspace-layer.ts";
import { matchWorking } from "../../model/live/workspace-pull.ts";
import type { CanvasNode } from "./map-types.ts";
import { boundsOf, edgeGeometry, fitTransform, rgbaFromHex, type Bounds, type Point, type Position, type Pt } from "../../model/geometry.ts";
import { drawFlightDot, drawPulseFx, replayFireAt, travelPos } from "./kb-life-draw.ts";
import { memoryDotRadius } from "../../model/live/kb-dot-size.ts";
import { computeGroupShapes, drawGroupShapes, groupAt, type GroupShape } from "../../model/group-regions.ts";
import { homeClearRadius, settleAroundHome } from "../../model/home-repel.ts";
import { effectiveZoom, type LabelObstacle } from "../../model/label-lod.ts";
import { LabelPass, type GroupTitle } from "../../model/label-pass.ts";
import { type LayoutEdge, type LayoutNode } from "../../model/layout-constants.ts";
import { isMotionReduced, type MotionMode } from "../../model/live/motion-mode.ts";
import { recentreCamera, recentreOffset } from "../../model/recentre.ts";
import { routeDepSprings, routeFilteredEdges, routeLinkSet } from "../../model/route-layout.ts";
import { DEFAULT_RENDER_SETTINGS, type GraphRenderSettings } from "../../model/settings/schema.ts";
import { DEFAULT_REGION_TUNING, sanitizeRegionTuning, type RegionTuning } from "../../model/settings/tuning.ts";
import { labelsOn } from "../../model/simple-settings.ts";
import { sectionAlpha, zoomRatioOf } from "../../model/zoom-gates.ts";
import {
  backingSize,
  cancelMotion,
  createCameraState,
  currentDpr,
  fit as fitCamera,
  refreshFitZoom,
  resize as resizeCamera,
  setTransform,
  stepZoom,
  worldToScreen,
  type CameraState,
} from "./camera-engine.ts";
import { FIRE_MS, REPLAY_TIMING, REPLAY_WOLF_ALPHA } from "../../model/kb-replay.ts";
import { advanceHover, baseCacheKey, canReuseBase, createFrameLoop, createHover, setHover, type FrameLoop, type HoverState } from "./frame-loop.ts";
import { LiveOverlay, LIVE_DEFAULTS, type OverlayHighlight, type OverlayHit, type OverlayHost } from "./live-overlay.ts";
import type { CanvasColors, CanvasData, CanvasGroup, RendererCallbacks } from "./map-types.ts";
import { glyphNodeIds, glyphPlacement } from "./workspace-glyph.ts";
import { createPointerInput, type PinNode } from "./pointer-input.ts";
import { blitRegions, buildRegionBitmap, regionAnchors, regionRebuildDue, type RegionAnchor, type RegionCanvas, type WorldRect } from "./region-bitmap.ts";
import {
  getFactoryTuning,
  getFactoryTuningFocus,
  setFactoryReadoutSource,
  subscribeFactoryTuning,
  subscribeFactoryTuningFocus,
} from "../../model/factory-tuning.ts";
import { factoryDistances } from "../../model/factory-readout.ts";
import {
  advanceSim,
  applyFactoryTuningLive,
  applyPhysicsTuning,
  buildSim,
  commitNow,
  createSimState,
  destroySim,
  moveHome,
  reheat,
  type SimState,
} from "./sim-driver.ts";

/** lucide git-branch and folder, in their 24 x 24 box: the workspace centre glyphs. */
const WORKSPACE_GLYPH_D = {
  "git-branch": "M6 3v12M15 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0M18 9a9 9 0 0 1-9 9",
  folder: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
} as const;
const workspaceGlyphs = new Map<string, Path2D>();
const workspaceGlyph = (icon: keyof typeof WORKSPACE_GLYPH_D): Path2D => {
  let p = workspaceGlyphs.get(icon);
  if (!p) workspaceGlyphs.set(icon, (p = new Path2D(WORKSPACE_GLYPH_D[icon])));
  return p;
};

export type { CanvasCluster, CanvasColors, CanvasData, CanvasEdge, CanvasGroup, CanvasNode, RendererCallbacks } from "./map-types.ts";

const NO_OBSTACLES = { n: 0, sig: 0 };
const DEFAULT_COLORS: CanvasColors = { node: "#888888", edge: "#888888", label: "#888888", hoverText: "#ffffff" };

const GLOW_SCALE = 2.4; // hover and pulse halo: outer radius as a multiple of the disc radius
const GLOW_ALPHA = 0.35; // halo opacity at the disc edge
const PULSE_MS = 2000; // default activity-pulse length
const PULSE_REDUCED_MS = 800; // static-halo length under reduced motion
const ROUTE_REHEAT_ALPHA = 0.3; // gentle reheat on route select/deselect (a drag's own level)
/** Nodes, edges and labels that do not match the search draw at this opacity. */
const SEARCH_DIM = 0.2;
const REST_DIM = 0.3; // the rest of the map while a route is selected
/** Opacity of dimmed nodes (den topics, archived work). */
const DIM_ALPHA = 0.4;
/** Faint (related / wikilink) edges draw at this fraction of the edge alpha. */
const FAINT_EDGE_ALPHA = 0.4;
const EMPTY_TITLES: GroupTitle[] = [];
const SIM_FIELDS = new Set(["x", "y", "vx", "vy", "fx", "fy", "index"]); // mutated by the sim; not content
/** A drawn edge never gets thinner than this on screen, px. */

/** One batch of nodes that share a look: drawn with a single fill (disc) or stroke (ring). */
interface NodeGroup {
  color: string;
  /** Fill/stroke opacity (dimmed nodes draw faded). */
  alpha: number;
  /** 0 = filled disc; > 0 = ring outline width, world units. */
  lineWidth: number;
  path: Path2D;
}

/** The shared motion-mode input: only the Motion setting turns movement off (the OS Reduce motion switch is ignored). */
function motionOff(mode: MotionMode = "on"): boolean {
  return isMotionReduced(mode);
}

const bboxOf = boundsOf;

/** The identical-refetch signature: everything but the sim's own fields; maps and sets are listed by content. */
function contentKey(data: CanvasData): string {
  return JSON.stringify(data, (key, v) => (SIM_FIELDS.has(key) ? undefined : v instanceof Map ? [...v] : v instanceof Set ? [...v] : v));
}

class GraphCanvasRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private callbacks!: RendererCallbacks;
  private data = null as CanvasData | null;
  /** id -> node: the same objects the sim moves, so the drawn position is the sim's. */
  private nodeById = new Map<string, PinNode>();
  private settings: GraphRenderSettings = DEFAULT_RENDER_SETTINGS;
  private regionTuning = DEFAULT_REGION_TUNING as RegionTuning;
  private worldBBox: Bounds | null = null;
  /** The restored camera while the user hasn't touched it: re-checked against the world bbox on every setData (staged loads),
   *  dropped once the user moves the camera or a fit replaces it. */
  private restoredCamera: { x: number; y: number; k: number } | null = null;

  private readonly camera: CameraState;
  private readonly simState: SimState;
  private readonly hover: HoverState<PinNode> = createHover<PinNode>();
  private readonly frame: FrameLoop;
  private readonly input: ReturnType<typeof createPointerInput>;
  private readonly resizeObserver: ResizeObserver;

  /** Effective visibility: every node minus the route-hidden (collapsed) ones; null = all. */
  private visible = null as ReadonlySet<string> | null;
  /** Search matches stay bright, everything else draws at SEARCH_DIM; null = no search. */
  private highlight: ReadonlySet<string> | null = null;
  private searchHighlight: ReadonlySet<string> | null = null;
  private route: DepRouteSelection | null = null;
  /** Route selection: while set, the rest of the map is dimmed and the SAME sim runs on a different link set (`simEdges`: route
   *  members' hierarchy links dropped, route edges added) plus the weak route line force. `edges` are the hierarchy edges drawn. */
  private straighten: { key: string; members: ReadonlySet<string>; edges: LayoutEdge[]; simEdges: LayoutEdge[]; depSprings: LayoutEdge[] } | null = null;
  private selectedId: string | null = null;
  private hasBlocked = false;
  /** Content signature (no positions or sim state) of the data last applied. */
  private dataKey = "";
  private destroyed = false;

  /** Layers 1-7b rendered once per base change (offscreen, device pixels); overlay frames blit it instead of redrawing ~2k nodes. */
  private baseLayer: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
  private baseKey = "";
  /** Node paths grouped by look (colour × disc/ring × dim × outline), so a frame is one fill/stroke per group, not per node. */
  private nodeGroups: NodeGroup[] = [];
  private shaftsPath = new Path2D();
  private faintShaftsPath: Path2D = new Path2D();
  /** Edges with an end outside the search matches (empty without a search). */
  private searchDimShaftsPath: Path2D = new Path2D();
  private geometryReady = false;
  private geometryVersion = -1;

  private regionBitmap: { canvas: HTMLCanvasElement; rect: WorldRect } | null = null;
  private regionBuiltVersion = -1 as number;
  private regionFrames = 0;
  private regionMeta: RegionAnchor[] = [];

  /** Semantic-zoom labels (levels, collisions, fades): see label-pass.ts. */
  private labels = new LabelPass();
  /** Live-activity pulses: node id → start time, length, and whether reduced motion was on when it began (static halo, short fixed
   *  time, no rAF loop). Animated ones keep the loop running until they expire. */
  private pulses = new Map<string, { start: number; ms: number; reduce: boolean }>();
  private pulseTimers = new Set<ReturnType<typeof setTimeout>>();
  /** KB replay fires: a path of node ids lit as an overlay on top of the base (nothing underneath changes). */
  private fires: Array<{ ids: string[]; start: number; reduce: boolean; dot?: { from: Pt; color: string; r: number } }> = [];

  /** The live overlay (wolves, satellites, pulses): drawn above the nodes inside THIS loop; null = nothing changes. */
  private overlay: LiveOverlay | null = null;
  /** Replay with Live off: a LiveOverlay that holds just the wolves a playing batch names (drawn dim); null when Live is on or no replay plays. */
  private replayOverlay: LiveOverlay | null = null;
  /** The ticked wolves (Wolves checklist); null = all. Unticked wolves draw no replay body and send no replay dot (the path still lights). */
  private wolfFilter: ReadonlySet<string> | null = null;
  private replayNames: readonly string[] | null = null;
  private overlayBroken = false;
  private overlayHoverKey: string | null = null;
  private overlayHostCache: OverlayHost | null = null;
  private savedWolves: ReadonlyMap<string, Pt> | null = null;
  /** The effective label zoom of the last frame, and the wolf badges as label obstacles (reused every frame). */
  private lastLabelZe = 0;
  private readonly badgeObstacles: LabelObstacle[] = [];
  private replacedNodes: ReadonlySet<string> = new Set();

  private groupShapes: GroupShape[] = [];
  private groupShapesKey = "";
  private groupShapesFor: CanvasGroup[] | undefined;
  private titlesFor: GroupShape[] | null = null;
  private titles: GroupTitle[] = [];
  private extentFor: Map<string, PinNode> | null = null;
  private extent = 0;

  private unsubFactoryTuning: () => void = () => {}; // TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)

  constructor(
    private readonly canvas: HTMLCanvasElement,
    hooks: RendererCallbacks,
    initialCamera?: { x: number; y: number; k: number } | null,
  ) {
    const context2d = canvas.getContext("2d");
    if (!context2d) throw new Error("graph canvas: no 2d context");
    this.ctx = context2d;
    // TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
    // Live, local: rewrite the running sim's forces in place (rAF-coalesced), then a gentle reheat. No rebuild, no layout reset.
    let queued = false;
    const offTuning = subscribeFactoryTuning(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (this.destroyed) return;
        applyFactoryTuningLive(this.simState, getFactoryTuning());
        this.markDirty();
      });
    });
    const offFocus = subscribeFactoryTuningFocus(() => this.setHighlight(this.searchHighlight));
    setFactoryReadoutSource(() => factoryDistances(this.data?.nodes ?? [], this.data?.edges ?? []));
    this.unsubFactoryTuning = () => {
      offTuning();
      offFocus();
      setFactoryReadoutSource(null);
    };
    this.callbacks = hooks;
    this.camera = createCameraState({ onCameraMove: (c) => this.callbacks.onCameraMove?.(c), markDirty: () => this.markDirty() });
    this.simState = createSimState({ onCommit: (positions) => this.callbacks.onCommit(positions) });
    this.frame = createFrameLoop({
      requestFrame: (cb) => requestAnimationFrame(cb),
      cancelFrame: (h) => cancelAnimationFrame(h),
      now: () => performance.now(),
      advanceZoom: (dt) => stepZoom(this.camera, dt),
      advanceHover: (dt) => advanceHover(this.hover, dt),
      advanceSim: () => advanceSim(this.simState),
      overlayStep: (now, dtSec) => {
        if (this.geometryReady) this.guardOverlay((o) => o.step(now, dtSec, this.overlayHost(), this.camera.transform.k), undefined);
        if (this.geometryReady && !this.overlay) this.replayOverlay?.step(now, dtSec, this.overlayHost(), this.camera.transform.k);
      },
      overlayNeedsFrames: (now) =>
        this.firesAnimate() || this.guardOverlay((o) => o.needsFrames(now), false) || (!this.overlay && !!this.replayOverlay?.needsFrames(now)),
      pulsesAnimate: () => {
        for (const p of this.pulses.values()) if (!p.reduce) return true;
        return false;
      },
      labelsNeedFrames: () => this.labels.needsFrames(),
      overlayMinFrameMs: () => this.guardOverlay((o) => o.minFrameMs, this.overlay ? 0 : (this.replayOverlay?.minFrameMs ?? 0)),
      draw: (forceBase) => this.draw(forceBase),
    });
    const self = this;
    this.input = createPointerInput({
      camera: this.camera,
      sim: this.simState,
      hover: this.hover,
      markDirty: () => this.markDirty(),
      nodes: () => (this.data?.nodes ?? []) as PinNode[],
      visible: () => this.visible,
      radiusOf: (n) => this.radiusOf(n),
      get callbacks() {
        return self.callbacks;
      },
      overlayHit: (pos, pointerType) => this.overlayHit(pos, pointerType),
      setOverlayHover: (hit) => this.setOverlayHover(hit),
      denHit: (pos, pointerType) => this.guardOverlay((o) => o.denHitTest(pos.x, pos.y, this.camera.transform, pointerType === "touch" ? 18 : 8), false),
      denDragTo: (x, y) => this.guardOverlay((o) => o.dragDenTo(x, y), undefined),
      denDrop: () => this.guardOverlay((o) => o.dropDen(), undefined),
      denUnpin: () => this.guardOverlay((o) => o.unpinDen(), false),
      groupAt: (wx, wy) => groupAt(this.shapesNow(), wx, wy),
      zoomToGroup: (id) => void this.zoomToGroup(id),
      rect: () => this.canvas.getBoundingClientRect(),
      setCursor: (c) => {
        this.canvas.style.cursor = c;
      },
      capture: (id) => {
        try {
          this.canvas.setPointerCapture(id);
        } catch {
          /* a stubbed or already-ended pointer */
        }
      },
      release: (id) => {
        try {
          this.canvas.releasePointerCapture(id);
        } catch {
          /* nothing was captured */
        }
      },
    });
    if (initialCamera) {
      setTransform(this.camera, { k: initialCamera.k, x: initialCamera.x, y: initialCamera.y }); // reported, so an untouched restored camera is persisted back
      this.camera.hasFit = true;
      this.restoredCamera = { x: initialCamera.x, y: initialCamera.y, k: initialCamera.k }; // validated against the world once data and size are known
    }
    canvas.addEventListener("wheel", this.onWheel, { passive: false }); // the map takes the wheel (preventDefault)
    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("lostpointercapture", this.onPointerCancel);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("dblclick", this.onDoubleClick);
    // The native menu on a full-bleed custom canvas is never useful.
    this.canvas.addEventListener("contextmenu", this.onContextMenu);
    this.resizeObserver = new ResizeObserver(() => this.syncSize());
    this.resizeObserver.observe(this.canvas);
    this.syncSize();
  }

  // ── state the tests and the live layer read ──

  private get transform(): { k: number; x: number; y: number } {
    return this.camera.transform;
  }
  private set transform(t: { k: number; x: number; y: number }) {
    this.camera.transform = { k: t.k, x: t.x, y: t.y };
    this.markDirty();
  }
  private get sim() {
    return this.simState.sim;
  }
  private get simActive(): boolean {
    return this.simState.active;
  }
  private set simActive(on: boolean) {
    this.simState.active = on;
  }
  private get geoVersion(): number {
    return this.simState.geoVersion;
  }
  /** Same objects as `nodeById`: the sim moves the renderer's own nodes in place. */
  private get simById(): Map<string, PinNode> {
    return this.nodeById;
  }

  private nodeOf(id: string) {
    return this.nodeById.get(id);
  }

  private markDirty() {
    this.frame.markDirty();
  }

  /** The cached geometry, the group shapes and the label choice key on this. */
  private bumpGeometry(): void {
    this.simState.geoVersion++;
  }

  /** Embedded graphs (a panel, not the page) keep the whole graph fitted to their container on every resize until the user pans or zooms. */
  setAutoFit(on: boolean): void {
    this.camera.autoFit = on;
    if (on) this.fit();
  }

  // ── data and settings ──

  setData(data: CanvasData) {
    // A refetch that changed nothing (same ids, styles, links, and every node where the renderer has it) must not rebuild the sim.
    const dataKey = contentKey(data);
    if (
      this.data &&
      dataKey === this.dataKey &&
      data.nodes.every((n) => {
        const cur = this.nodeById.get(n.id);
        return !!cur && cur.x === n.x && cur.y === n.y;
      })
    ) {
      return;
    }
    this.dataKey = dataKey;
    // A rest state waiting out its debounce belongs to the OLD nodes: commit it before they are replaced.
    this.flushCommit();
    let moved = false;
    if (!this.data) moved = this.recentreOnFirstLoad(data);
    this.data = data;
    this.nodeById = new Map(data.nodes.map((n) => [n.id, n as PinNode]));
    this.hasBlocked = data.nodes.some((n) => n.blocked);
    this.labels.setHierarchy(this.nodeById.keys(), data.edges, data.depths ?? new Map());
    this.refreshVisible();
    this.worldBBox = bboxOf(data.nodes);
    if (this.clearHomeDisc(data)) {
      moved = true;
      this.worldBBox = bboxOf(data.nodes);
    }
    if (moved) {
      const positions = {} as Record<string, Position>;
      for (const n of data.nodes) positions[n.id] = { x: n.x, y: n.y };
      void this.callbacks.onCommit(positions);
    }
    this.validateRestoredCamera();
    // Fresh nodes, fresh sim: parked at rest (the layout only moves on a drag or a reheat). The server spoke (merge or refetch);
    // any pending commit was flushed above.
    this.straighten = null;
    this.buildSim();
    if (this.route) this.applyStraighten(this.route);
    this.bumpGeometry();
    this.regionBuiltVersion = -1;
    if (!this.camera.hasFit) this.fit();
    else refreshFitZoom(this.camera, this.worldBBox);
    this.markDirty();
  }

  /** Flash the halo on these nodes for `ms`, fading out. Ids not in the graph are ignored. Under reduced motion the halo is static
   *  for a short fixed time (PULSE_REDUCED_MS) instead of fading, with no loop. Returns how many landed. */
  pulse(ids: readonly string[], ms = PULSE_MS): number {
    const now = globalThis.performance.now();
    const reduce = motionOff(this.settings.live?.motion);
    const len = reduce ? PULSE_REDUCED_MS : ms;
    let n = 0;
    for (const id of ids) {
      if (!this.nodeById.has(id)) continue;
      this.pulses.set(id, { start: now, ms: len, reduce });
      n++;
    }
    if (n > 0) {
      this.markDirty();
      // Reduced motion draws once now and once at expiry; no loop.
      if (reduce) {
        const t = setTimeout(() => {
          this.pulseTimers.delete(t);
          this.markDirty();
        }, len + 16);
        this.pulseTimers.add(t);
      }
    }
    return n;
  }

  /** KB replay with Live off: draw these wolves dimly (live's own wolf bodies and positions, alpha 0.4) so a dot has a start point; null hides them. Live on: nothing to do, the wolves are already drawn. `colors` is the roster's wolf colours. */
  setWolfFilter(names: readonly string[] | null): void {
    this.wolfFilter = names === null ? null : new Set(names);
    this.overlay?.setWolfFilter(names);
    if (this.replayNames) this.setReplayWolves(this.replayNames, this.replayColors);
  }

  private replayColors: ReadonlyMap<string, string> | undefined;

  setReplayWolves(allNames: readonly string[] | null, colors?: ReadonlyMap<string, string>): void {
    this.replayNames = allNames;
    this.replayColors = colors ?? this.replayColors;
    colors = this.replayColors;
    const names = allNames && this.wolfFilter ? allNames.filter((n) => this.wolfFilter!.has(n)) : allNames;
    if (!names || names.length === 0 || this.overlay) {
      if (this.replayOverlay) {
        this.replayOverlay = null;
        this.requestRedraw();
      }
      return;
    }
    const o = this.replayOverlay ?? (this.replayOverlay = new LiveOverlay(() => this.requestRedraw()));
    o.configure({ ...LIVE_DEFAULTS, memory: false, motion: motionOff(this.settings.live?.motion) ? "off" : "on" });
    if (colors) o.setWolfColors(colors);
    if (this.savedWolves) o.setSavedPositions(this.savedWolves);
    o.dispatch({ type: "roster", wolves: names, now: Date.now() });
    if (this.geometryReady) {
      o.step(globalThis.performance.now(), 0.016, this.overlayHost(), this.camera.transform.k);
      o.items(this.overlayHost(), this.camera.transform.k, Date.now());
    }
    this.requestRedraw();
  }

  /** KB replay: the same animation as live mode's KB write (the shared kb-life-draw helpers): a wolf-coloured dot flies to the domain node (none with live mode off), then the nerve runs from the domain out to the entry, stays lit, with a ring at the entry as the head arrives (FIRE_MS in all). Drawn on top; no dim, no geometry rebuild. Ids not in the graph are skipped. Reduced motion: as live (the lit path, no travel). */
  fire(ids: readonly string[], wolf?: string): void {
    const live = ids.filter((id) => this.nodeById.has(id));
    if (live.length === 0) return;
    const reduce = motionOff(this.settings.live?.motion);
    const now = globalThis.performance.now();
    // A known wolf (its drawn position from the live overlay; none with live mode off) sends a dot to the entry first; the path lights on arrival.
    const wp = wolf && !reduce && (!this.wolfFilter || this.wolfFilter.has(wolf)) ? (this.overlay ?? this.replayOverlay)?.wolfPos(wolf) : null;
    this.fires.push(wp ? { ids: live, start: now, reduce, dot: { from: { x: wp.x, y: wp.y }, color: wp.color, r: wp.r } } : { ids: live, start: now, reduce });
    this.requestRedraw();
    if (reduce) {
      const t = setTimeout(() => {
        this.pulseTimers.delete(t);
        this.requestRedraw();
      }, FIRE_MS + 16);
      this.pulseTimers.add(t);
    }
  }

  /** KB replay fires, drawn on top of the cached base (camera transform already set): hierarchy edges between consecutive path nodes, then node glows. Expired fires drop. */
  private drawFires(ctx: CanvasRenderingContext2D, k: number, now: number): void {
    const at = new Map<(typeof this.fires)[number], ReturnType<typeof replayFireAt>>();
    this.fires = this.fires.filter((f) => {
      const r = replayFireAt(now - f.start, f.reduce, !!f.dot, REPLAY_TIMING);
      at.set(f, r);
      return r.st.phase !== "done";
    });
    for (const f of this.fires) {
      const { travel, st } = at.get(f)!;
      const pts = f.ids.flatMap((id) => {
        const n = this.nodeOf(id);
        return n && (!this.visible || this.visible.has(id)) ? [n] : [];
      });
      if (pts.length === 0) continue;
      if (f.dot && travel !== null) drawFlightDot(ctx, travelPos(f.dot.from, pts[0]!, travel, k, false), memoryDotRadius(f.dot.r, k), f.dot.color, 1, false);
      if (travel !== null) continue;
      const domId = f.ids.find((id) => id.startsWith("dom:"));
      const color = (domId ? this.nodeById.get(domId)?.color : undefined) ?? (this.data?.colors ?? DEFAULT_COLORS).node;
      ctx.save();
      ctx.lineCap = "round";
      drawPulseFx(
        ctx,
        { kind: "merge", outcome: "create" },
        pts,
        pts[pts.length - 1]!,
        color,
        st,
        k,
        f.reduce,
        false,
        REPLAY_TIMING.fade,
        REPLAY_TIMING.glow,
        REPLAY_TIMING.pulse,
      );
      ctx.restore();
    }
  }

  /** True while a non-reduced fire is alive: keeps the frame loop running without repainting the base. */
  private firesAnimate(): boolean {
    for (const f of this.fires) if (!f.reduce) return true;
    return false;
  }

  setSettings(settings: GraphRenderSettings) {
    const next = settings;
    this.settings = next;
    this.bumpGeometry(); // node discs and edge trims bake the sizes
    this.markDirty();
  }

  /** Region rendering tuning (the persisted settings feed it): invalid values fall back to defaults. Forces a region bitmap rebuild. */
  setRegionTuning(input: unknown): void {
    const tuned = sanitizeRegionTuning(input);
    this.regionTuning = tuned;
    this.regionBuiltVersion = -1;
    this.markDirty();
  }

  /** Physics tuning: compared by value (the settings object is swapped with equal contents on every mount); only a real change
   *  rebuilds and re-anneals the layout. */
  setPhysicsTuning(input: unknown): void {
    applyPhysicsTuning(this.simState, input, () => this.buildSim());
    this.markDirty();
  }

  /** The selected dependency route (bright arrows, dimmed shipped nodes, parallel highlight), or null for none. */
  setRoute(route: DepRouteSelection | null): void {
    this.route = route;
    this.refreshVisible();
    this.applyStraighten(route);
    this.markDirty();
  }

  /** Warm the parked sim up so a capped first layout finishes frame by frame; the rest state goes out through onCommit. */
  settleLayout(): void {
    reheat(this.simState, 1);
    this.markDirty();
  }

  /** Select (or clear) a route: swap the link set the sim runs on, add or drop the route line force, and reheat gently so the map
   *  relaxes into the new shape the way it does after a drag. Keyed by the route's shape: stepping the cursor changes nothing here.
   *  No positions are touched. */
  private applyStraighten(route: DepRouteSelection | null): void {
    const data = this.data;
    if (!data) return;
    const layout = route?.layout;
    let key: string | null = null;
    if (route && layout && this.nodeById.has(layout.root) && this.nodeById.has(layout.target)) {
      key = `${layout.root}>${layout.target}:${layout.steps.map((st) => st.join(",")).join(";")}|${[...route.edges].join(",")}|${[...route.done].join(",")}|${[...(route.hidden ?? [])].join(",")}`;
    }
    if (key === (this.straighten?.key ?? null)) return;
    if (key && route) {
      const members = new Set([...route.nodes].filter((id) => this.nodeById.has(id)));
      this.straighten = {
        key,
        members,
        edges: routeFilteredEdges(data.edges, members),
        simEdges: routeLinkSet(data.edges, members, route.edges, (id) => this.nodeById.has(id)),
        depSprings: routeDepSprings(data.depSprings ?? [], route.nodes, route.edges),
      };
    } else {
      this.straighten = null;
    }
    // Same sim, different links (+ the line force); positions and any drag pin carry over.
    this.buildSim();
    reheat(this.simState, ROUTE_REHEAT_ALPHA);
  }

  /** Opacity factor of a node/edge outside the straightened route. */
  private restDim(id: string): number {
    return this.straighten && !this.straighten.members.has(id) ? REST_DIM : 1;
  }

  /** Everything minus the route's hidden (collapsed-feature) tasks. */
  private refreshVisible(): void {
    const hidden = this.route?.hidden;
    if (!hidden || hidden.size === 0) {
      this.visible = null;
      return;
    }
    this.visible = new Set((this.data ? this.data.nodes.map((n) => n.id) : []).filter((id) => !hidden.has(id)));
  }

  /** Search: matches keep full brightness, every other node, edge and label draws at SEARCH_DIM (nothing is hidden). Null clears it. */
  setHighlight(highlight: ReadonlySet<string> | null): void {
    this.searchHighlight = highlight;
    this.applyHighlight();
  }

  private applyHighlight(): void {
    const search = this.searchHighlight;
    // TEMP factory tuning: while a tuning slider is hovered or dragged, the Factory, its children and its domain stay lit.
    if (getFactoryTuningFocus() && this.data) this.highlight = new Set(this.data.nodes.filter((n) => /^(fac|facw|facs|dom):/.test(n.id)).map((n) => n.id));
    else this.highlight = search;
    this.bumpGeometry(); // node and edge alphas are baked into the cached geometry
    this.markDirty();
  }

  /** Opacity factor of a node outside the search matches. */
  private searchDim(id: string): number {
    if (!this.highlight) return 1;
    return this.highlight.has(id) ? 1 : SEARCH_DIM;
  }

  /** The first data of a renderer: a layout sitting off the origin is translated to it (recentre.ts), the camera shifted by the same
   *  world offset so the screen is unchanged. The origin gravity and depth anchor then have nothing to pull, so the first drag or
   *  reheat does not slide the whole graph. Later data is left alone: the camera is world-relative and was already settled.
   *  True when the nodes moved (the caller commits them once). */
  private recentreOnFirstLoad(data: CanvasData): boolean {
    const off = recentreOffset(data.nodes);
    if (!off) return false;
    for (const n of Array.from(data.nodes)) {
      n.x -= off.x;
      n.y -= off.y;
    }
    if (this.camera.hasFit) {
      setTransform(this.camera, recentreCamera(this.camera.transform, off));
      if (this.restoredCamera) {
        const t = this.camera.transform;
        this.restoredCamera = { x: t.x, y: t.y, k: t.k };
      }
    }
    return true;
  }

  /** A restored camera the user hasn't touched must frame the world; if it doesn't, drop it so the graph is fitted instead. Checked
   *  on EVERY bbox change while the camera is untouched, so a staged load is judged on the data that finally arrives. The restored
   *  camera stays armed until a laid-out check happens (the w/h < 10 guard returns before the check), then until the user moves it. */
  private validateRestoredCamera(size: { w: number; h: number } = this.camera): void {
    const rc = this.restoredCamera;
    if (!rc || !this.worldBBox || !this.data || this.data.nodes.length === 0) return;
    const t = this.camera.transform;
    if (t.x !== rc.x || t.y !== rc.y || t.k !== rc.k) {
      this.restoredCamera = null; // the user moved it: theirs now
      return;
    }
    if (size.w < 10 || size.h < 10) return; // not laid out yet; the next setData/resize checks
    // Owner decision (work-wolfpack-2wEvr00): fit on every page visit's first laid-out load, not only when the stored camera is off the
    // graph (cameraFramesWorld says whether it was). The saved camera is replaced; later pans persist as before.
    this.restoredCamera = null;
    this.camera.hasFit = false;
  }

  // ── camera ──

  /** Fit the whole graph in the viewport (80 px margin, centred). */
  fit(): void {
    this.worldBBox = bboxOf(this.data?.nodes ?? []) ?? this.worldBBox;
    fitCamera(this.camera, this.worldBBox);
  }

  /** Current world positions of every node (the sim moves them in place), so a refetch can hand the same layout back to setData. */
  positions(): Map<string, Position> {
    const out: Map<string, Position> = new Map();
    for (const n of this.data?.nodes ?? []) out.set(n.id, { x: n.x, y: n.y });
    return out;
  }

  /** Screen position (canvas-relative px) of a node under the current camera, or null when the node is unknown. */
  nodeScreenPos(id: string): Pt | null {
    const n = this.nodeOf(id);
    return n ? worldToScreen(this.camera.transform, n) : null;
  }

  /** Move the camera to frame the given nodes (padding included, zoom capped at maxK so a lone node isn't blown up). Returns false
   *  when none of the ids is a known, visible node. */
  focusOn(ids: readonly string[], maxK = 4, animate = false): boolean {
    const { w, h } = this.camera;
    if (w < 10 || h < 10) return false;
    const pts: Point[] = [];
    for (const id of ids) {
      const n = this.nodeOf(id);
      if (!n || (this.visible && !this.visible.has(id))) continue;
      pts.push(n);
    }
    const box = bboxOf(pts);
    if (!box) return false;
    const k = Math.min(fitTransform(box, w, h).k, maxK);
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;
    cancelMotion(this.camera);
    const dest = { k, x: w / 2 - cx * k, y: h / 2 - cy * k };
    if (animate) {
      this.camera.flight = dest; // a ~200 ms glide (stepZoom); reduced motion passes animate=false and jumps
      this.markDirty();
    } else {
      setTransform(this.camera, dest);
    }
    return true;
  }

  /** Pan (keeping the zoom) so the node is on screen; no-op when it already is. True when the camera moved. */
  panIntoView(id: string, margin = 60): boolean {
    const { w, h } = this.camera;
    const p = this.nodeScreenPos(id);
    if (!p || w < 10 || h < 10) return false;
    if (p.x >= margin && p.x <= w - margin && p.y >= margin && p.y <= h - margin) return false;
    const { x, y, k } = this.camera.transform;
    setTransform(this.camera, { k, x: x + w / 2 - p.x, y: y + h / 2 - p.y });
    return true;
  }

  /** Stop the loop, send a waiting rest state, and detach every listener and observer. Afterwards nothing schedules a frame. */
  destroy(): void {
    this.destroyed = true;
    this.unsubFactoryTuning();
    this.frame.destroy();
    this.overlay = null;
    this.baseLayer = null;
    this.flushCommit();
    destroySim(this.simState);
    const observer = this.resizeObserver;
    observer.disconnect();
    for (const t of this.pulseTimers) clearTimeout(t);
    this.pulseTimers.clear();
    const c = this.canvas;
    c.removeEventListener("wheel", this.onWheel);
    c.removeEventListener("pointerdown", this.onPointerDown);
    c.removeEventListener("pointermove", this.onPointerMove);
    c.removeEventListener("pointerup", this.onPointerUp);
    c.removeEventListener("pointercancel", this.onPointerCancel);
    c.removeEventListener("lostpointercapture", this.onPointerCancel);
    c.removeEventListener("pointerleave", this.onPointerLeave);
    c.removeEventListener("dblclick", this.onDoubleClick);
    c.removeEventListener("contextmenu", this.onContextMenu);
    c.style.cursor = "";
  }

  // ── live overlay ──

  /** Set once the overlay threw: it is skipped for the rest of the session so the graph itself keeps rendering. */
  private guardOverlay<T>(fn: (o: LiveOverlay) => T, fallback: T): T {
    const o = this.overlay;
    if (!o || this.overlayBroken) return fallback;
    try {
      return fn(o);
    } catch (err) {
      this.overlayBroken = true;
      console.error("live overlay disabled after an error", err);
      return fallback;
    }
  }

  /** The wolves' saved floating positions (ids `home:<wolf>`); handed to the overlay now and whenever one is attached. */
  setSavedWolves(saved: ReadonlyMap<string, Pt>): void {
    this.savedWolves = saved;
    this.guardOverlay((o) => o.setSavedPositions(saved), undefined);
  }

  /** Attach (or detach with null) the live overlay. The caller owns its lifetime; the renderer only draws and hit-tests it. */
  setOverlay(o: LiveOverlay | null, cbs?: Pick<RendererCallbacks, "onOverlayHover" | "onOverlaySelect">): void {
    this.overlay = o;
    if (o) this.replayOverlay = null; // Live draws the wolves itself
    this.overlayBroken = false;
    if (o) o.onDenMove = () => this.syncHome();
    if (o && this.wolfFilter) o.setWolfFilter([...this.wolfFilter]); // a fresh overlay starts unfiltered
    this.callbacks = { ...this.callbacks, onOverlayHover: cbs?.onOverlayHover, onOverlaySelect: cbs?.onOverlaySelect };
    if (o && this.savedWolves) this.guardOverlay((ov) => ov.setSavedPositions(this.savedWolves!), undefined);
    if (!o) {
      this.setOverlayHover(null);
      this.setReplacedNodes(new Set());
    }
    this.markDirty();
  }

  /** Node ids whose dot the overlay replaces with its own (a feature hub on its work node): the base skips their discs, keeps edges
   *  and labels. Only a CHANGED set rebuilds the geometry and so the cached base; the same set again is a no-op. */
  setReplacedNodes(ids: ReadonlySet<string>): void {
    const cur = this.replacedNodes;
    if (ids.size === cur.size) {
      let same = true;
      for (const id of ids) {
        if (!cur.has(id)) {
          same = false;
          break;
        }
      }
      if (same) return;
    }
    this.replacedNodes = new Set(ids);
    this.bumpGeometry();
    this.markDirty();
  }

  /** Which of these node ids are on the map (the activity replay picks its fly-to target from them). */
  nodesOnMap(ids: readonly string[]): Set<string> {
    return new Set(ids.filter((id) => this.nodeById.has(id)));
  }

  /** The map's tree edges and node ids, for the kbdemo to pick real filing targets from. */
  demoGraph(): { edges: readonly { from: string; to: string }[]; ids: string[] } {
    return { edges: this.data?.edges ?? [], ids: [...this.nodeById.keys()] };
  }

  /** Ring a node / target / wolf on the overlay (the activity feed's hover); null clears it. */
  setOverlayHighlight(h: OverlayHighlight | null): void {
    this.overlay?.setHighlight(h);
  }

  /** Request a redraw (the overlay calls this when its state changes). */
  requestRedraw(): void {
    this.frame.requestRedraw();
  }

  /** The home disc the overlay draws: centre = the bbox centre (host.center()), radius = icon + gap at the fit zoom, in world units.
   *  NOT the origin: the stored layout is only re-centred when far off, so the drawn home is usually elsewhere. */
  private homeDisc(bb: Bounds): { x: number; y: number; radius: number } {
    const { w, h } = this.camera;
    const k = w >= 10 && h >= 10 ? fitTransform(bb, w, h, 40).k : this.camera.kFit;
    const pin = this.overlay && !this.overlayBroken ? this.guardOverlay((o) => o.denPinned(), null) : null;
    return { x: pin?.x ?? (bb.minX + bb.maxX) / 2, y: pin?.y ?? (bb.minY + bb.maxY) / 2, radius: homeClearRadius(k) };
  }

  /** The Den moved (dragged, released, restored): the sim's repeller follows its live position and the sim warms gently. */
  private syncHome(): void {
    if (!this.worldBBox || !this.simState.home) return;
    moveHome(this.simState, this.homeDisc(this.worldBBox));
    this.markDirty();
  }

  /** Gently settle KB and work nodes away from home (soft repeller) at load (the live sim only runs on drag, and the hub's cached
   *  settle never saw this home). True when anything moved. */
  private clearHomeDisc(data: CanvasData): boolean {
    if (!this.worldBBox) return false;
    const d = this.homeDisc(this.worldBBox);
    return settleAroundHome(data.nodes as unknown as LayoutNode[], d, d.radius);
  }

  /** Bounding radius of all nodes about the graph's centre, for the wolves' free roam. Cached per base graph (nodeById identity). */
  private extentRadiusOf(): number | null {
    if (this.extentFor !== this.nodeById) {
      const b = this.worldBBox;
      const cx = b ? (b.minX + b.maxX) / 2 : 0;
      const cy = b ? (b.minY + b.maxY) / 2 : 0;
      let r = 0;
      for (const n of this.nodeById.values()) r = Math.max(r, Math.hypot(n.x - cx, n.y - cy));
      this.extent = r;
      this.extentFor = this.nodeById;
    }
    return this.extent > 0 ? this.extent : null;
  }

  private overlayHost(): OverlayHost {
    const data = this.data;
    const colors = data?.colors ?? DEFAULT_COLORS;
    if (this.overlayHostCache && this.overlayHostCache.colors === colors) return this.overlayHostCache;
    const host: OverlayHost = {
      nodePos: (id) => {
        const n = this.nodeOf(id);
        return n ? { x: n.x, y: n.y } : null;
      },
      hasNode: (id) => this.nodeById.has(id),
      nodeColor: (id) => this.nodeById.get(id)?.color,
      groups: () => this.data?.groups ?? [],
      edgesOf: () => this.data?.edges ?? [],
      nodeRadius: (id) => {
        const n = this.nodeOf(id);
        return n ? this.radiusOf(n) : null;
      },
      nodeLabel: (id) => this.nodeById.get(id)?.label,
      featureProgress: (id) => {
        const p = this.data?.featureProgress?.get(id);
        return p ? { done: p.done, total: p.total } : null;
      },
      setReplacedNodes: (ids) => this.setReplacedNodes(ids),
      extentRadius: () => this.extentRadiusOf(),
      labelZoom: () => this.lastLabelZe,
      center: () => {
        const b = this.worldBBox;
        return b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : { x: 0, y: 0 };
      },
      colors,
      fontFamily: data?.fontFamily ?? "sans-serif",
    };
    this.overlayHostCache = host;
    return host;
  }

  /** The overlay thing under the pointer; touch gets a bigger pick pad. */
  private overlayHit(pos: Pt, pointerType: string): OverlayHit | null {
    return this.guardOverlay((o) => o.hitTest(pos.x, pos.y, this.camera.transform, pointerType === "touch" ? 18 : 8), null);
  }

  private setOverlayHover(hit: OverlayHit | null): void {
    const key = hit ? hit.item.kind + ":" + hit.item.key : null;
    if (key === this.overlayHoverKey) return;
    this.overlayHoverKey = key;
    this.overlay?.setHover(key);
    this.callbacks.onOverlayHover?.(hit);
  }

  // ── input (the handlers are the pointer module's; these are the listener references) ──

  private onWheel = (e: WheelEvent): void => this.input.onWheel(e);
  private onPointerDown = (e: PointerEvent): void => this.input.onPointerDown(e);
  private onPointerMove = (e: PointerEvent): void => this.input.onPointerMove(e);
  private onPointerUp = (e: PointerEvent): void => this.input.onPointerUp(e);
  private onPointerCancel = (e: PointerEvent): void => this.input.onPointerCancel(e);
  private onPointerLeave = (e: PointerEvent): void => this.input.onPointerLeave(e);
  private onDoubleClick = (e: MouseEvent): void => this.input.onDoubleClick(e as PointerEvent);
  private onContextMenu = (e: Event): void => this.input.onContextMenu(e);

  /** A node's disc radius in world units (nodeSize × its multiplier). */
  private radiusOf(n: object): number {
    return this.settings.nodeSize * ((n as { radius?: number }).radius ?? 1);
  }

  /** The hovered node (null clears it); the fade runs in the frame loop. */
  private setHoverNode(node: PinNode | null): void {
    if (setHover(this.hover, node)) this.markDirty();
  }

  /** The selected node: its label and its parent chain stay shown (the card owner calls this). */
  setSelectedNode(id: string | null): void {
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.markDirty();
  }

  /** Group bubbles at the current positions (recomputed when the geometry or the search filter changes). */
  private shapesNow(): GroupShape[] {
    const groups = this.data?.groups;
    if (!groups || groups.length === 0) return (this.groupShapes = []);
    const key = `${this.geoVersion}|${this.visible ? this.visible.size : -1}`;
    if (this.groupShapesFor !== groups) {
      this.groupShapesFor = groups;
      this.groupShapesKey = "";
    }
    if (key !== this.groupShapesKey) {
      this.groupShapesKey = key;
      this.groupShapes = computeGroupShapes(groups, (id) => this.nodeById.get(id), this.visible);
    }
    return this.groupShapes;
  }

  /** The group titles for the label pass: rebuilt only when the group shapes were (same array = same identity, so the pass skips its work). */
  private groupTitles(): GroupTitle[] {
    const shapes = this.shapesNow();
    if (shapes.length === 0) return EMPTY_TITLES;
    if (this.titlesFor !== shapes) {
      this.titlesFor = shapes;
      this.titles = shapes.map((s) => ({ id: s.id, label: s.label, color: s.color, x: s.cx, y: s.cy, size: s.size }));
    }
    return this.titles;
  }

  /** Zoom the camera to a group's bubble (the phone tap). True when the group exists. */
  zoomToGroup(id: string): boolean {
    const { w, h } = this.camera;
    const s = this.shapesNow().find((g) => g.id === id);
    if (!s || w < 10 || h < 10) return false;
    const t = fitTransform(s.box, w, h, 40);
    cancelMotion(this.camera);
    setTransform(this.camera, t);
    return true;
  }

  // ── physics ──

  /** Debounced rest-state commit. A new drag cancels it; setData and destroy FLUSH it so a settled arrangement is never lost. */
  private flushCommit(): void {
    this.simState.commit.flush();
  }

  private buildSim() {
    const data = this.data;
    if (!data) return;
    const st = this.straighten;
    buildSim(this.simState, {
      nodes: data.nodes as unknown as LayoutNode[],
      edges: st?.simEdges ?? data.edges,
      linkLengths: data.linkLengths,
      depSprings: st?.depSprings ?? data.depSprings,
      groups: data.groups,
      clusters: data.clusters,
      depths: data.depths,
      home: this.worldBBox ? this.homeDisc(this.worldBBox) : null,
      routeLayout: st && this.route?.layout ? this.route.layout : null,
    });
  }

  // ── size and frame ──

  private syncSize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    const dpr = currentDpr();
    this.canvas.width = backingSize(w, dpr);
    this.canvas.height = backingSize(h, dpr);
    this.validateRestoredCamera({ w, h });
    // Once fitted the previous centre stays at the new centre; first size, or an embedded graph (autoFit), fits instead.
    resizeCamera(this.camera, w, h, this.worldBBox);
    this.guardOverlay((o) => o.onResize(), undefined);
    this.draw(true);
  }

  /** The offscreen base layer at the main canvas' pixel size, or null when it cannot be had (the base then draws straight to the canvas). */
  private ensureBaseLayer(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    try {
      if (!this.baseLayer) {
        const canvas: HTMLCanvasElement = document.createElement("canvas");
        const layerCtx = canvas.getContext("2d");
        if (!layerCtx) return null;
        this.baseLayer = { canvas, ctx: layerCtx };
      }
      const l = this.baseLayer;
      if (l.canvas.width !== w || l.canvas.height !== h) {
        l.canvas.width = w;
        l.canvas.height = h; // also clears
        this.baseKey = "";
      }
      return l;
    } catch {
      return null;
    }
  }

  private makeRegionCanvas(w: number, h: number): RegionCanvas | null {
    try {
      const canvas: HTMLCanvasElement = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      return ctx ? { canvas, ctx } : null;
    } catch {
      return null;
    }
  }

  /** Rebuild the region bitmap and the cluster label anchors at the current positions. */
  private buildRegions() {
    this.regionBuiltVersion = this.simState.geoVersion;
    const data = this.data;
    if (!data) {
      this.regionBitmap = null;
      this.regionMeta = [];
      return;
    }
    const nodeAt = (id: string) => this.nodeById.get(id);
    // Anchors are wanted whether or not the regions are drawn.
    this.regionMeta = regionAnchors(data.clusters ?? [], nodeAt, this.visible);
    this.regionBitmap = buildRegionBitmap(
      {
        clusters: data.clusters ?? [],
        subClusters: data.subClusters ?? [],
        edges: this.straighten?.edges ?? data.edges,
        nodeAt,
        visible: this.visible,
        tuning: this.regionTuning,
      },
      (w, h) => this.makeRegionCanvas(w, h),
    );
  }

  /** Node discs, rings and edge segments as batched paths (one per look), rebuilt when the geometry changes. */
  private buildGeometry() {
    const data = this.data;
    if (!data) return;
    const { visible } = this;
    const isVisible = (id: string) => visible === null || visible.has(id);
    const colors = data.colors ?? DEFAULT_COLORS;
    // Node discs and rings: one Path2D per look, one fill/stroke each per frame. A ring is an arc stroked INSIDE its radius
    // (outer edge = the radius), so picking, edges and labels all see the same disc.
    const groups = new Map<string, NodeGroup>();
    const glyphIds = glyphNodeIds(data.glyphs);
    for (const n of Array.from(data.nodes)) {
      if (!isVisible(n.id) || this.replacedNodes.has(n.id) || glyphIds.has(n.id)) continue;
      const r = this.radiusOf(n);
      const ring = n.shape === "ring" ? Math.min(Math.max(n.ring ?? 0.25, 0.05), 1) * r : 0;
      const routeDone = !!this.route?.nodes.has(n.id) && this.route.done.has(n.id);
      const color = routeDone ? ROUTE_DONE_COLOR : (n.color ?? colors.node);
      const alpha = (routeDone ? DEP_STYLE.routeDoneNodeAlpha : (n.dim ? DIM_ALPHA : 1) * this.restDim(n.id)) * this.searchDim(n.id);
      const key = `${color}|${alpha}|${ring.toFixed(3)}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { color, alpha, lineWidth: ring, path: new Path2D() }));
      const arcR = ring > 0 ? r - ring / 2 : r;
      g.path.moveTo(n.x + arcR, n.y);
      g.path.arc(n.x, n.y, arcR, 0, Math.PI * 2);
    }
    this.nodeGroups = [...groups.values()];

    // Edges: plain line segments trimmed to clear both discs. Faint (related / wikilink) edges and edges with an end outside the
    // search matches go in their own paths, drawn lighter.
    const shafts: Path2D = new Path2D();
    const faintShafts = new Path2D();
    const searchDimShafts = new Path2D();
    const hl = this.highlight;
    for (const e of this.straighten?.edges ?? data.edges) {
      if (!(isVisible(e.from) && isVisible(e.to))) continue;
      const a = this.nodeOf(e.from);
      const b = this.nodeOf(e.to);
      if (!a || !b) continue;
      const g = edgeGeometry(a, b, this.radiusOf(a), this.radiusOf(b));
      if (!g) continue;
      // An edge is bright only when both its ends match; the rest share one dimmed path.
      const path = hl && !(hl.has(e.from) && hl.has(e.to)) ? searchDimShafts : "faint" in e && e.faint ? faintShafts : shafts;
      path.moveTo(g.from.x, g.from.y);
      path.lineTo(g.to.x, g.to.y);
    }
    this.shaftsPath = shafts as Path2D;
    this.faintShaftsPath = faintShafts;
    this.searchDimShaftsPath = searchDimShafts;
    this.geometryReady = true;
    this.geometryVersion = this.geoVersion;
    // Node labels are the label pass's (label-pass.ts), measured lazily there.
  }

  /** Blocked rings, the route's node halos and "+N" badges, then (zoomed into a Factory, or on a route) the dependency arrows. */
  private drawDependencyLayer(ctx: CanvasRenderingContext2D, ratio: number, k: number, w: number, h: number): void {
    const data = this.data;
    if (!data) return;
    const { visible } = this;
    const route = this.route;
    const arrowsOn = this.settings.depArrows || !!route;
    const depEdges = arrowsOn ? (data.depEdges ?? []) : [];
    // Nothing to draw: no route, no blocked nodes, no dependency edges.
    if (!route && !this.hasBlocked && depEdges.length === 0) return;
    ctx.save();
    // Blocked rings (always on) and the route's node halos.
    for (const n of route || this.hasBlocked ? data.nodes : []) {
      if (visible && !visible.has(n.id)) continue;
      const r = this.radiusOf(n);
      if (n.blocked) {
        ctx.globalAlpha = n.dim ? DIM_ALPHA : 1;
        ctx.strokeStyle = DEP_COLORS.blockedRing;
        ctx.lineWidth = r * DEP_STYLE.blockedRingWeight;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r * DEP_STYLE.blockedRingScale, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (route && route.nodes.has(n.id)) {
        ctx.globalAlpha = route.done.has(n.id) ? DEP_STYLE.routeDoneNodeAlpha : 1;
        ctx.strokeStyle = route.done.has(n.id) ? ROUTE_DONE_COLOR : route.parallel.has(n.id) ? DEP_COLORS.parallel : DEP_COLORS.route;
        ctx.lineWidth = r * DEP_STYLE.haloWeight;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r * DEP_STYLE.haloScale, 0, Math.PI * 2);
        ctx.stroke();
        if (route.cursor === n.id) {
          // The card's cursor: a second, wider and heavier ring.
          ctx.globalAlpha = 1;
          ctx.lineWidth = r * DEP_STYLE.haloWeight * 2.2;
          ctx.beginPath();
          ctx.arc(n.x, n.y, r * DEP_STYLE.haloScale * 1.35, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    // "+N" badge on each collapsed feature (click the node to expand it).
    if (route?.collapsed?.size) {
      ctx.font = `600 ${Math.max(this.settings.labelSize * 1.1, 1)}px ${data.fontFamily ?? "sans-serif"}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = DEP_COLORS.route;
      ctx.globalAlpha = 1;
      for (const [id, count] of route.collapsed) {
        const n = this.nodeOf(id);
        if (!n || (visible && !visible.has(id))) continue;
        const r = this.radiusOf(n);
        ctx.fillText(`+${count}`, n.x + r * DEP_STYLE.haloScale * 1.1, n.y - r * DEP_STYLE.haloScale);
      }
    }
    // Arrows.
    const { x: tx, y: ty } = this.camera.transform;
    const list = buildDepDrawList({
      edges: depEdges,
      factories: data.subClusters ?? [],
      positions: this.nodeById, // id → node, already indexed
      viewport: { minX: -tx / k, minY: -ty / k, maxX: (w - tx) / k, maxY: (h - ty) / k },
      ratio,
      visible,
      route,
    });
    const head = DEP_STYLE.headLength / k;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const stroke = (a: DepArrow): void => {
      const from = this.nodeById.get(a.from);
      const to = this.nodeById.get(a.to);
      if (!from || !to) return;
      const g = edgeGeometry(from, to, this.radiusOf(from), this.radiusOf(to));
      if (!g) return;
      const color = !a.bright ? DEP_COLORS.faintDep : a.done ? ROUTE_DONE_COLOR : a.parallel ? DEP_COLORS.parallel : DEP_COLORS.route;
      ctx.globalAlpha = a.bright ? 1 : DEP_STYLE.faintAlpha;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = (a.done ? DEP_STYLE.doneWidth : a.bright ? DEP_STYLE.routeWidth : DEP_STYLE.faintWidth) / k;
      ctx.beginPath();
      ctx.moveTo(g.from.x, g.from.y);
      ctx.lineTo(g.to.x, g.to.y);
      ctx.stroke();
      const ang = Math.atan2(g.to.y - g.from.y, g.to.x - g.from.x);
      ctx.beginPath();
      ctx.moveTo(g.to.x, g.to.y);
      ctx.lineTo(g.to.x - head * Math.cos(ang - 0.4), g.to.y - head * Math.sin(ang - 0.4));
      ctx.lineTo(g.to.x - head * Math.cos(ang + 0.4), g.to.y - head * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fill();
    };
    for (const a of list.arrows) stroke(a);
    ctx.restore();
  }

  /** Layers 1-7b in world units; the context already carries the camera. */
  private paintBase(ctx: CanvasRenderingContext2D, data: CanvasData, ratio: number, k: number, regionAlpha: number, now: number): void {
    const colors = data.colors ?? DEFAULT_COLORS;
    // 0. Group bubbles: large soft regions behind the domain regions (few shapes, cheap).
    if (data.groups?.length) drawGroupShapes(ctx, this.shapesNow(), k, data.fontFamily);

    // 1. Region bitmap: the blurred cluster tint, fading in as the camera zooms into a section.
    if (this.regionBitmap && regionAlpha > 0.01) {
      blitRegions(ctx, this.regionBitmap.canvas, this.regionBitmap.rect, regionAlpha);
    }

    // 3. Edges: plain segments from cached paths, constant width on screen (a true 0-width stroke is undefined: floor at a
    // hairline). Faint edges draw lighter; a search or a route dims the rest.
    ctx.strokeStyle = colors.edge;
    ctx.lineWidth = edgeStrokeWidth(this.settings.edgeWidth, k);
    ctx.lineCap = "round";
    const edgeDim = this.straighten ? REST_DIM : 1;
    ctx.save();
    ctx.globalAlpha = edgeDim;
    {
      const sp = this.shaftsPath;
      ctx.stroke(sp);
    }
    ctx.globalAlpha = FAINT_EDGE_ALPHA * edgeDim;
    ctx.stroke(this.faintShaftsPath);
    if (this.highlight) {
      ctx.globalAlpha = SEARCH_DIM * edgeDim;
      ctx.stroke(this.searchDimShaftsPath);
    }
    ctx.restore();

    // 4. Nodes: one cached Path2D per look: filled discs, stroked rings.
    for (const g of this.nodeGroups) {
      ctx.globalAlpha = g.alpha;
      if (g.lineWidth > 0) {
        ctx.strokeStyle = g.color;
        ctx.lineWidth = g.lineWidth;
        ctx.stroke(g.path);
      } else {
        ctx.fillStyle = g.color;
        ctx.fill(g.path);
      }
    }
    ctx.globalAlpha = 1;
    this.drawWorkspaceGlyphs(ctx, data, k);

    // 5. Dependency layer: blocked rings, route halos, then (zoomed into a Factory only) the arrows. All colours from dep-palette.
    this.drawDependencyLayer(ctx, ratio, k, this.camera.w, this.camera.h);

    // 6. (Node labels live in the semantic-zoom pass at the end of draw: label-pass.ts.)

    // 7. Hover glow (topmost over content): a halo in the node's colour, on the fade factor. World units like everything else.
    // Shows even when labels are zoomed out (hover is its own affordance, not a label).
    const hn = this.hover.node;
    if (hn && this.hover.fade > 0 && (!this.visible || this.visible.has(hn.id))) {
      const nodeR = this.radiusOf(hn);
      const glowOuter = nodeR * GLOW_SCALE;
      const color = hn.color ?? colors.node;
      const glow = ctx.createRadialGradient(hn.x, hn.y, nodeR, hn.x, hn.y, glowOuter);
      glow.addColorStop(0, rgbaFromHex(color, GLOW_ALPHA * this.hover.fade));
      glow.addColorStop(1, rgbaFromHex(color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(hn.x, hn.y, glowOuter, 0, Math.PI * 2);
      ctx.fill();
    }

    // 7b. Activity pulses: the same halo, in the node's colour, fading with age (static while reduced motion is on). Expired ones drop.
    for (const [id, p] of this.pulses) {
      const age = (now - p.start) / p.ms;
      if (age >= 1) {
        this.pulses.delete(id);
        continue;
      }
      const n = this.nodeOf(id);
      if (!n || (this.visible && !this.visible.has(id))) continue;
      const strength = p.reduce ? 1 : 1 - age;
      const nodeR = this.radiusOf(n);
      const outer = nodeR * (p.reduce ? GLOW_SCALE : GLOW_SCALE + 0.6 * age);
      const color = n.color ?? colors.node;
      const glow = ctx.createRadialGradient(n.x, n.y, nodeR, n.x, n.y, outer);
      glow.addColorStop(0, rgbaFromHex(color, Math.min(1, GLOW_ALPHA * 2 * strength)));
      glow.addColorStop(1, rgbaFromHex(color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(n.x, n.y, outer, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** The workspace glyph (lucide git-branch on a git trunk, folder on a folder workspace's dom: node) stands in for the node's disc: centred, the disc's diameter, with the disc's dimming alpha. Hit, hover ring and pulses still use the disc radius. */
  private drawWorkspaceGlyphs(ctx: CanvasRenderingContext2D, data: CanvasData, k: number): void {
    for (const g of data.glyphs ?? []) {
      const n = this.nodeById.get(g.node);
      if (!n || (this.visible && !this.visible.has(n.id))) continue;
      const p = glyphPlacement(n, this.radiusOf(n), k);
      ctx.save();
      ctx.globalAlpha = (n.dim ? DIM_ALPHA : 1) * this.restDim(n.id) * this.searchDim(n.id);
      ctx.translate(p.tx, p.ty);
      ctx.scale(p.scale, p.scale);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = g.color;
      ctx.stroke(workspaceGlyph(g.icon));
      ctx.restore();
    }
  }

  /** The Workspace layer (work-wolfpack-YP16nuz): the Workspace node and its branches float above the graph, outside the sim. Each sits at the balance point of everything that pulls it (its parent, its worked children, its agent). */
  private wsLayer = new WorkspaceLayer();
  private wsLastMs = 0;
  /** Saved Workspace and branch positions: a node with no floating body starts at its saved point. */
  setSavedWorkspace(saved: ReadonlyMap<string, Pt>): void {
    this.wsLayer.seed(saved);
  }
  private wsLinked = false;

  private applyWsPull(): void {
    const groups = this.data?.wsTrees ?? [];
    const now = globalThis.performance.now();
    const dt = this.wsLastMs ? (now - this.wsLastMs) / 1000 : 0;
    this.wsLastMs = now;
    if (groups.length === 0) return;
    const reduce = motionOff(this.settings.live?.motion);
    const live = !!this.overlay && !this.overlayBroken && !reduce;
    // A working thread with no matching branch pulls nothing.
    const matches = live ? matchWorking(groups, this.overlay!.workingThreads()) : [];
    if (matches.length > 0 || this.wsLinked) {
      this.overlay?.setBranchLinks(matches.map((m) => ({ key: m.key, node: m.node })));
      this.wsLinked = matches.length > 0;
    }
    const agents = new Map<string, Pt[]>();
    for (const m of matches) (agents.get(m.node) ?? agents.set(m.node, []).get(m.node)!).push(m.pos);
    const factory = (name: string): Pt | null => {
      const n = this.nodeById.get(`fac:${name}`) ?? this.nodeById.get(`dom:${name}`);
      return n ? { x: n.x, y: n.y } : null;
    };
    const held = (id: string): Pt | null => {
      const n = this.nodeById.get(id);
      return n && n.fx != null && n.fy != null ? { x: n.fx, y: n.fy } : null;
    };
    const released = this.wsLayer.step(groups, factory, held, dt, reduce, agents, this.settings.nodeSize);
    for (const g of groups) {
      for (const id of [...g.members, ...(g.branches ?? []).map((b) => b.node)]) {
        const p = this.wsLayer.pos(id);
        const n = this.nodeById.get(id);
        if (p && n) {
          n.x = p.x;
          n.y = p.y;
        }
      }
    }
    if (released.length > 0) {
      this.simState.moved = true;
      this.simState.commit.schedule();
    } // a dropped node saves where it was let go
    if (this.wsLayer.busy) {
      this.bumpGeometry();
      this.markDirty();
    }
  }

  private draw(forceBase = false): void {
    this.applyWsPull();
    this.drawFrame(forceBase);
  }

  private drawFrame(forceBase = false): void {
    const baseStale = this.frame.beginDraw(forceBase);
    const data = this.data;
    if (!data) return;
    const cam = this.camera;
    const { k, x: tx, y: ty } = cam.transform;
    const dpr = currentDpr();
    const ctx = this.ctx;
    const { settings } = this;
    if (this.geometryVersion !== this.geoVersion) this.buildGeometry();
    // Regions rebuild at rest or at settle; while the sim runs, only every few frames.
    if (
      regionRebuildDue({ builtVersion: this.regionBuiltVersion, geoVersion: this.geoVersion, simActive: this.simState.active, framesSince: this.regionFrames })
    ) {
      this.buildRegions();
      this.regionFrames = 0;
    } else {
      this.regionFrames++;
    }
    if (!this.geometryReady) return;
    const now = globalThis.performance.now();
    const ratio = zoomRatioOf(cam.kFit, k);
    const regionAlpha = sectionAlpha(ratio, settings.labelZoom);

    // Layers 1-7b go to an offscreen cache and are reused while only the overlay changes. Besides the dirty flags, a key of everything
    // the base reads that can change without markDirty guards against a stale picture; a live sim or a hover fade never reuses it.
    const pxW = this.canvas.width;
    const pxH = this.canvas.height;
    const key = baseCacheKey({
      tx,
      ty,
      k,
      dpr,
      pxW,
      pxH,
      geoVersion: this.geoVersion,
      regionVersion: this.regionBuiltVersion,
      hoverId: this.hover.node?.id ?? "",
      hoverFade: this.hover.fade,
      pulseCount: this.pulses.size,
    });
    const layer = this.ensureBaseLayer(pxW, pxH);
    const reuse = canReuseBase({ hasLayer: !!layer, stale: baseStale, simActive: this.simState.active, key, lastKey: this.baseKey });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    if (!reuse) {
      const target = layer ? layer.ctx : ctx;
      if (layer) {
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.clearRect(0, 0, pxW, pxH);
      }
      target.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);
      this.paintBase(target, data, ratio, k, regionAlpha, now);
      this.baseKey = layer ? key : "";
    }
    if (layer) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(layer.canvas, 0, 0);
    }

    // 7c. KB replay fires, over the cached base (the base is not repainted while only fires animate), then the live overlay: wolves, satellites, trails, pulses, rings (same camera; nothing when it has no data).
    ctx.setTransform(k * dpr, 0, 0, k * dpr, tx * dpr, ty * dpr);
    this.drawFires(ctx, k, now);
    this.guardOverlay((o) => o.draw(ctx, this.overlayHost(), k, performance.now()), undefined);
    if (!this.overlay) this.replayOverlay?.drawWolvesOnly(ctx, this.overlayHost(), k, performance.now(), REPLAY_WOLF_ALPHA);
    // 7d. Back to CSS-pixel scale (no camera) for the passes below.
    {
      const unit = dpr;
      ctx.setTransform(unit, 0, 0, unit, 0, 0);
    }

    const labelZe = effectiveZoom(1 / ratio, settings.labelZoom);
    this.lastLabelZe = labelZe;
    const obs = this.guardOverlay((o) => o.fillObstacles(this.badgeObstacles, cam.transform), NO_OBSTACLES);
    // 8. Labels, topmost: semantic zoom by hierarchy level, collisions resolved by level, hover/selection chain always shown.
    this.labels.draw({
      ctx,
      tx,
      ty,
      k,
      w: cam.w,
      h: cam.h,
      ze: labelZe,
      depthStep: settings.sectionDepthStep,
      obstacles: this.badgeObstacles,
      obstacleCount: obs.n,
      obstacleSig: obs.sig,
      on: labelsOn(settings),
      clusterLabels: settings.clusterLabels,
      clusterScale: settings.clusterLabelSize / DEFAULT_RENDER_SETTINGS.clusterLabelSize,
      hoverId: this.hover.node && this.hover.target > 0 ? this.hover.node.id : null,
      selectedId: this.selectedId,
      reduce: motionOff(settings.live?.motion),
      privateView: settings.privateView,
      textColor: (data.colors ?? DEFAULT_COLORS).label,
      fontFamily: data.fontFamily ?? "sans-serif",
      nodes: this.nodeById,
      radiusOf: (n) => this.radiusOf(n),
      visible: this.visible,
      highlight: this.highlight,
      groups: this.groupTitles(),
      geoVersion: this.geoVersion,
      now: performance.now(),
    });
  }
}

export { GraphCanvasRenderer };

// The sim commit helper is re-exported for the unit tests of the collaborators only; the facade itself commits through the sim state.
void commitNow;
void (undefined as unknown as typeof setHover);
