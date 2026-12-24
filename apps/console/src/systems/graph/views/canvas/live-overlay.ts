/**
 * The live overlay controller: owns the LiveState (src/core/graph/live), the wolf bodies (a PARALLEL lightweight sim that only reads graph
 * node positions, so KB nodes never move because of wolves), the satellite layout, drawing through the effect registry, and hit-testing.
 * The renderer (graph-canvas.ts) calls `step` and `draw` from its own rAF tick and asks `needsFrames()` whether to keep the loop alive.
 */
import {
  DEFAULT_LIVE_OPTIONS,
  emptyLiveState,
  workShortId,
  homeDomainOf,
  liveActive,
  liveSignature,
  handoffEdges,
  reduceLive,
  onlyWolves,
  subagentAlpha,
  threadAlpha,
  trailAlpha,
  type LiveAction,
  type LiveSubagent,
  type LiveThread,
  type LiveTrail,
  type LiveWolf,
  type LiveOptions,
  type LiveState,
  type LiveTarget,
  featureTethers,
} from "../../model/live/live-state";
import { activeFocus, isFocusNode, touchFocus, type FocusTouch } from "../../model/live/focus";
import { hubWorkNodeId, ownerThreadKey, subagentTaskNodeId, targetNodeId, threadSlugOf } from "../../model/live/live-targets";
import { effectiveWolfColor, wolfColorTokens } from "../../model/wolf-color";
import { treePathOf } from "../../model/live/kb-nerve";
import { threadKey } from "../../../../shared/activity-feed/thread-key";
import { featureOfThread } from "../../../../shared/activity-feed/feature-of-thread";
import { threadFocusNode } from "../../model/live/focus-thread";
import { LABEL_LEVELS, type LabelObstacle } from "../../model/label-lod";
import { progressShare } from "../../model/feature-progress";
import { redact } from "../../model/privacy";
import type { Decision } from "../../../../shared/query/kb-decisions";
import {
  applyKbDecisions,
  kbWaitingDomains,
  emptyKbLife,
  isKbVerb,
  kbLifeRate,
  reduceKbLife,
  stepKbLife,
  syncPendingKb,
  type KbPendingItem,
} from "../../model/live/kb-life";
import { isMotionReduced, type MotionMode } from "../../model/live/motion-mode";
import { WOLF_HEAD_BOX, WOLF_HEAD_PATH } from "./wolf-head-path";
import { AMBER, EFFECTS, rgba, safeArc, safeZoom } from "../../model/live/live-effects";
import { floatOffset, nameHash } from "../../model/live/live-float";
import { LIVE_TUNING } from "../../model/live/live-tuning";
import {
  badgeLook,
  badgeRadiusPx,
  badgeRing,
  directTrip,
  isLightHex,
  parkingSpot,
  stateRingRadiusPx,
  subOrbitRadiusPx,
  subRadiusPx,
} from "../../model/live/live-badge";
import { balancePoint, keepApart, keepClear, pullWeight, releaseDrag, wolfSaveId, type Pull } from "../../model/live/live-wolf-float";
import { newMotion, restSlot, tetherStrength, wolfEvent, wolfStep, type WolfMotion } from "../../model/live/live-den";
import type { WorkingThread } from "../../model/live/workspace-pull";
import { subagentDotColor } from "../../model/live/subagent-color";
import { elasticStep, orbitPhase, pullFor, ringSlots, trailOrigin, type Elastic } from "../../model/live/live-rings";
import { newRepeller, repelStep, setRep, type Repeller } from "../../model/live/live-repel";
import { drawKbLife, type KbFocus, type KbHoverTarget } from "./kb-life-draw";

export interface Pt {
  x: number;
  y: number;
}
export interface OverlayHost {
  nodePos(id: string): Pt | null;
  hasNode(id: string): boolean;
  nodeColor(id: string): string | undefined;
  center(): Pt;
  /** The tree edges (either direction): a filed entry's nerve pulse runs along them. */
  edgesOf?(): readonly { from: string; to: string }[];
  /** Bounding radius (world) of all nodes about `center()`; the wolves roam over a fraction of it. Absent or null: no roam. Cached by the host. */
  extentRadius?(): number | null;
  /** Base-layer radius (world) and label of a node: a hub on it is drawn a little larger and its card names the work item. */
  nodeRadius?(id: string): number | null;
  nodeLabel?(id: string): string | undefined;
  /** The canvas groups (id, colour): a subagent dot takes its workspace bubble's colour. */
  groups?(): readonly { id: string; color: string }[];
  /** Done and total child work items of a work node (archived excluded); null or total 0: no progress ring. */
  featureProgress?(id: string): { done: number; total: number } | null;
  /** Tell the base layer which node dots the overlay replaces (hubs on their work nodes). Only called when the set changes. */
  setReplacedNodes?(ids: ReadonlySet<string>): void;
  /** The graph's effective label zoom (label-lod effectiveZoom); the badge pills show from the leaf level on. */
  labelZoom?(): number;
  colors: { node: string; edge: string; label: string; hoverText: string };
  fontFamily: string;
}
export interface OverlaySettings {
  enabled: boolean;
  intensity: number;
  trailSec: number;
  subagentFadeSec: number;
  motion: MotionMode;
  memory: boolean;
  home: boolean;
  homeSpring: number;
  subPull: number;
}
export const LIVE_DEFAULTS: OverlaySettings = {
  enabled: true,
  intensity: 1,
  trailSec: 15,
  subagentFadeSec: 15,
  motion: "on",
  memory: true,
  home: true,
  homeSpring: 1,
  subPull: 1,
};

/** `settings.live ?? defaults`, typed loosely so it works before and after the settings panel gains the field. */
export function liveSettingsOf(settings: unknown): OverlaySettings {
  const l = (settings as { live?: Partial<OverlaySettings> } | null | undefined)?.live ?? {};
  const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    enabled: typeof l.enabled === "boolean" ? l.enabled : LIVE_DEFAULTS.enabled,
    intensity: num(l.intensity, LIVE_DEFAULTS.intensity, 1, 5),
    trailSec: num(l.trailSec, LIVE_DEFAULTS.trailSec, 0, 300),
    subagentFadeSec: num(l.subagentFadeSec, LIVE_DEFAULTS.subagentFadeSec, 0, 300),
    motion: l.motion === "off" ? "off" : "on",
    memory: l.memory !== false,
    home: l.home !== false,
    homeSpring: num(l.homeSpring, LIVE_DEFAULTS.homeSpring, 0.1, 5),
    subPull: num(l.subPull, LIVE_DEFAULTS.subPull, 0.1, 5),
  };
}

/** The main wolf is 1.4x the old icon: width in graph units before the clamps, and the screen-px clamps (it was 24 / 26 / 10). */
const WOLF_WORLD_SIZE = 34;
/** World units per reference px: the overlay's base size is 55% of the old 1:1 size, and it scales with the camera from there. */
const OVERLAY_UNIT = 0.55;
/** Below this wolf width on screen the thread dots and subagent icons are hidden (they would be sub-pixel specks). */
const WOLF_COMPACT_PX = 3;
/** Everything else (dots, hubs, subagents, offsets) is drawn in reference px for the old 26 px wolf and keeps that size: m divides the 1.4x out. */
const EVENT_MAX_AGE_MS = 20_000;
/** Dot radius, orbits and offsets are in reference px (drawn for a 26 px wolf); they keep that proportion at every zoom. */
const THREAD_DOT_R = 3.2;
/** Feature progress ring colour: one fixed green that reads on both themes (like AMBER). */
const PROGRESS_GREEN = "#4ade80";
/** A feature group with no node of its own sits this far (ref px) from its domain node. */
const HUB_FALLBACK_OFFSET = 34;
/** Idle float amplitude of a wolf in reference px (through scaleFor(k).m). */
const FLOAT_WOLF_PX = 3.5;
/** The feature hub's radius (reference px), its distance from its node, and from the domain node when it has no node of its own. */
const HUB_R = 7.5;
/** The handoff spring: a feature leans this fraction of the way toward its opener, at most HANDOFF_PULL_MAX overlay units. */
const HANDOFF_PULL = 0.06;
const HANDOFF_PULL_MAX = 18;
/** The launch burst when a subagent leaves its hub (ms). */
const LAUNCH_MS = 900;
const PULSE_R = 8;
const HL_R = 9;
const HL_PAD = 4;
/** Idle float amplitudes in reference px (through scaleFor(k).m): wolves about 3.5, subagent icons about 2. */
/** Offline wolves drift smaller and slower. */
const FLOAT_OFFLINE_AMP = 0.4;
const FLOAT_OFFLINE_SLOW = 1.6;
/** Fully zoomed out the wolves are tiny: the float shrinks to a quiet shimmer. */
const FLOAT_COMPACT_AMP = 0.3;
/** Frame floors (ms) by kind of need. */
const FAST_MS = 16;
const FAST_MOBILE_MS = 30;
const SLOW_MS = 100;
/** `p` limited to length `max`. */
function keepWithin(p: Pt, max: number): Pt {
  const d = Math.hypot(p.x, p.y);
  return d > max && d > 0 ? { x: (p.x / d) * max, y: (p.y / d) * max } : p;
}
/** A wolf body: its state machine (live-den.ts) gives the position; `rep` (live-repel.ts) holds the repulsion offset on top. */
interface Body {
  x: number;
  y: number;
  name: string;
  mot: WolfMotion;
  rep: Repeller;
  gid: number;
  placed: boolean;
  /** The node the wolf is working at (world): the faint tether is drawn to it while it lingers; its radius (screen px) keeps the badge clear of the dot. */
  target?: Pt;
  targetRPx?: number;
}
/** A feature group's elastic offset from its home (the hub position), its goal and when the goal lapses (wall ms). */
interface Group extends Elastic {
  gx: number;
  gy: number;
  until: number;
  rep: Repeller;
  gid: number;
}
/** Floating positions are saved when they moved more than this (world) and at most this often (ms). */
const SAVE_MIN_MOVE = 2;
const SAVE_EVERY_MS = 15000;
/** World coordinates beyond this are a runaway, never a place (matches the positions store). */
const SANE_COORD = 1e5;
const DEN_POS_ID = "homeden:den";
const DEN_PIN_ID = "homedenpin:den";
/** A trail's actor: followed live, with its last position as the fallback. */
interface TrailRef {
  actor: "wolf" | "chat" | "sub" | "pt";
  key: string;
  last: Pt;
}
/** A sub-agent: world position (ring slot + elastic offset), its angle on the parent's ring, and the elastic stretch goal. */
interface SubState {
  rep: Repeller;
  x: number;
  y: number;
  off: Elastic;
  gx: number;
  gy: number;
  until: number;
  born: number;
  ang: number;
  pk: string;
  parentKey?: string;
  a: LiveSubagent;
}
const FLOAT_MS = 40;
const FLOAT_MOBILE_MS = 60;

interface OverlayScale {
  /** Wolf icon width on screen, px. */
  wolfPx: number;
  /** World units per reference px (replaces the old `/ k`). */
  m: number;
  /** The wolf is at its MIN clamp: thread dots and subagent icons are hidden so they cannot scatter around a tiny cluster. */
  compact: boolean;
}
/** The one place the overlay's zoom scaling lives. */
function scaleFor(k: number): OverlayScale {
  // World units per reference px is constant: wolves, dots and satellites are world geometry and the camera scales them like den and KB nodes.
  const wolfPx = WOLF_WORLD_SIZE * OVERLAY_UNIT * k;
  return { wolfPx, m: OVERLAY_UNIT, compact: wolfPx <= WOLF_COMPACT_PX };
}
let homePath: Path2D | null = null;
const EMPTY_SUBS: LiveSubagent[] = [];
/** Empty a bucket map for the next frame, keeping its arrays in `pool` for reuse. */
function recycleBuckets<T>(map: Map<string, T[]>, pool: unknown[][]): void {
  for (const l of map.values()) {
    l.length = 0;
    pool.push(l);
  }
  map.clear();
}
/** The bucket for `key`, taken from the pool when it is new. */
function bucketOf<T>(map: Map<string, T[]>, key: string, pool: unknown[][]): T[] {
  let l = map.get(key);
  if (!l) {
    l = (pool.pop() as T[] | undefined) ?? [];
    map.set(key, l);
  }
  return l;
}

/** lucide house, in its 24 x 24 box: the den's placeholder icon. */
const homeGlyph = (): Path2D =>
  (homePath ??= new Path2D(
    "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  ));
const DIM_FILL = "#8b9099";
let botPath: Path2D | null = null;
/** lucide bot, in its 24 x 24 box: the sub-agent glyph. */
const botGlyph = (): Path2D =>
  (botPath ??= new Path2D("M4 10a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM12 8V4H8M2 14h2M20 14h2M15 13v2M9 13v2"));
let wolfHead: Path2D | null = null;
const wolfHeadPath = (): Path2D => (wolfHead ??= new Path2D(WOLF_HEAD_PATH));

/** "kb": a lit filed entry or a mote in flight; its `label` is the one-line hover summary. */
type OverlayKind = "wolf" | "thread" | "feature" | "subagent" | "kb";
export interface OverlayItem {
  kind: OverlayKind;
  key: string;
  wolf: string;
  threadId?: string;
  x: number;
  y: number;
  /** World radius. */
  r: number;
  alpha: number;
  needsYou: boolean;
  online: boolean;
  /** Wolf: any thread or subagent running. Thread: active (within its heartbeat life). */
  working?: boolean;
  color: string;
  label: string;
  /** Thread: an invisible anchor at its wolf's centre (not drawn, not pickable); the wolf's interaction lines start from the wolf icon itself. */
  anchor?: boolean;
  /** Feature: running subagents it has launched. */
  subCount?: number;
  /** Feature: share (0-1) of its work item's children completed; absent = no ring. */
  progress?: number;
  /** Feature: the graph node this hub IS (its work node) and that node's label; absent for a fallback hub near the domain. */
  nodeId?: string;
  nodeLabel?: string;
}
export interface OverlayHit {
  item: OverlayItem;
  ring: boolean;
  sx: number;
  sy: number;
}
export interface OverlayCard {
  title: string;
  lines: string[];
  /** What a click/tap on the card's button does. */
  action?: { kind: "open-thread" | "open-work" | "answer"; label: string; wolf: string; threadId?: string; workId?: string };
}
export interface AttachedRef {
  wolf: string;
  threadId: string;
}
/** What the activity feed asks the overlay to ring: a graph node id, an event target (resolved like a trail), or a wolf's glyph. */
export interface OverlayHighlight {
  nodeId?: string;
  target?: LiveTarget;
  wolf?: string;
  /** The filed entry's section chain (ids without `sec:`), for its tree path. */ sectionPath?: string[];
}

/** What the overlay is animating right now: fast (pulses, wolf motion, tugs, you-node, highlight), float (the idle drift) or slow (fades). */
export type FrameNeed = "none" | "slow" | "float" | "fast";

/** Per wolf, recomputed only when its state object changes: home domain and the home angle from the name hash. */
interface WolfMeta {
  w: LiveWolf;
  dom: string | undefined;
  ang: number;
}

export class LiveOverlay {
  /** What the overlay draws: `raw` narrowed to the ticked wolves (`allowed`; null = all). The reducer works on `raw`, so ticking a wolf back shows its full state. */
  private state: LiveState = emptyLiveState(Date.now());
  private raw: LiveState = this.state;
  private allowed: ReadonlySet<string> | null = null;
  private bodies = new Map<string, Body>();
  private wolfWorkspaces = new Map<string, readonly string[]>();
  private threadWs = new Map<string, string>();
  private focusWs = new Map<string, string>();
  /** Resting slot index per wolf (name order) and the count, recomputed only when the set of wolf names changes. */
  private ringIdx = new Map<string, number>();
  private ringCount = 1;
  private ringKey = "";
  private restTmp = new Map<string, Pt>();
  /** The last Home centre that was finite and sane (see centreOf). */
  private goodCentre: Pt = { x: 0, y: 0 };
  /** Where the owner dropped the den (pinned there until released, saved as `homeden:den` + `homedenpin:den`); null = its computed centre. `denKnown`: a pin flag was saved, so a release is saved too. */
  private denPin: Pt | null = null;
  private denKnown = false;
  /** Called when the pinned den point changes (dragged, released, restored), so the host can move what repels from it. */
  onDenMove: (() => void) | null = null;
  private denR = LIVE_TUNING.denRadiusPx;
  private groups = new Map<string, Group>();
  private nextGid = 0;
  private repelList: Repeller[] = [];
  private groupCentre = new Map<string, Pt>();
  private groupHome = new Map<string, Pt>();
  private seenTrails = new Set<string>();
  /** Per wolf: the entries and work items its home thread touched recently (pull the wolf, see forceTarget). */
  private focus = new Map<string, FocusTouch[]>();
  private workingSet = new Set<string>();
  /** Subagent bodies by key (spring-damper physics) and the list the frame steps; the items they draw as, by key. */
  private subBodies = new Map<string, SubState>();
  private subList: SubState[] = [];
  private subItems = new Map<string, OverlayItem>();
  /** Feature hubs by thread key and by short work id (the target of a wolf's own link). */
  private featureItems = new Map<string, OverlayItem>();
  private featureByWork = new Map<string, OverlayItem>();
  private anchorTmp: Pt = { x: 0, y: 0 };
  /** Saved floating positions by stable id (`home:<wolf>`, `feature:<workId>`), the last values written, and the pulls scratch list. */
  private saved = new Map<string, Pt>();
  private lastSaved = new Map<string, Pt>();
  private pullsScratch: Pull[] = [];
  private goalsScratch: Pt[] = [];
  private lastSaveAt = 0;
  private drag: { key: string } | null = null;
  /** Called with the positions to remember (ids as above); the host writes them to the saved-positions store. */
  onPersist: ((positions: Record<string, Pt>) => void) | null = null;
  private need: FrameNeed = "none";
  private wolfMeta = new Map<string, WolfMeta>();
  private hashes = new Map<string, number>();
  private bodyList: Body[] = [];
  /** Per-frame indexes (rebuilt by items()): the wolf and thread items by key. */
  private wolfItems = new Map<string, OverlayItem>();
  /** Per-frame scratch, reused (cleared, never reallocated): the buckets of stepSubs() and items(), and items()'s result. */
  private subGroups = new Map<string, SubState[]>();
  private subsByThread = new Map<string, LiveSubagent[]>();
  private threadsByWolf = new Map<string, { t: LiveThread; alpha: number }[]>();
  private bucketPool: unknown[][] = [];
  private itemsOut: OverlayItem[] = [];
  private threadItems = new Map<string, OverlayItem>();
  private trailRef = new Map<string, TrailRef>();
  /** Wolf colour keys as the roster has them (name -> palette key); resolved to the theme's accent when drawn. */
  private wolfColors = new Map<string, string>();
  /** The overlay thing under the pointer ("kind:key") and the camera zoom of the last step (screen px per world unit). */
  private hoverKey: string | null = null;
  private kNow = 1;
  /** Pill text widths by label (at 11 px), measured once. */
  private pillW = new Map<string, number>();
  private pillTheme: { colors: unknown; light: boolean } | null = null;
  private highlight: OverlayHighlight | null = null;
  /** KB life (memory pipeline motion): its own pure state, fed by the same events; drawn by kb-life-draw. */
  private kb = emptyKbLife(Date.now());
  /** The wall clock of the current frame (set in step, read by classifyNeed in the same frame). */
  private wall = Date.now();
  private kbFocus: KbFocus | null = null;
  /** What the last frame's KB life drew that the pointer can hover (world coordinates). */
  private kbTargets: KbHoverTarget[] = [];
  private settings: OverlaySettings = LIVE_DEFAULTS;
  private timer: ReturnType<typeof setInterval> | null = null;
  private mobileNow = false;
  /** Phone-sized or touch-first; recomputed on resize. */
  get mobile(): boolean {
    return this.mobileNow;
  }
  /** Movement is off: the Motion setting is off (the OS switch is ignored). State effects (rings, glows) still run, as fades. */
  get reduced(): boolean {
    return isMotionReduced(this.settings.motion);
  }

  constructor(private readonly requestFrame: () => void) {
    this.onResize();
  }

  /** The window or the graph changed size: re-read the phone check (a rotated or resized window changes the frame budget). */
  onResize(): void {
    const mq = (q: string) => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(q).matches;
    this.mobileNow = mq("(pointer: coarse)") || (typeof window !== "undefined" && window.innerWidth < 700);
  }

  /** What the last `needsFrames` found (none / slow / float / fast). */
  get frameNeed(): FrameNeed {
    return this.need;
  }

  /** The least time between overlay frames for the current need: ~60 fps (30 on phones) for motion, 25 (16) for the idle float, 10 for fades. */
  get minFrameMs(): number {
    switch (this.need) {
      case "fast":
        return this.mobileNow ? FAST_MOBILE_MS : FAST_MS;
      case "float":
        return this.mobileNow ? FLOAT_MOBILE_MS : FLOAT_MS;
      case "slow":
        return SLOW_MS;
      default:
        return 0;
    }
  }
  /** A wolf's drawn position and colour this frame; null when live mode is off or the wolf is not on the overlay. */
  wolfPos(name: string): { x: number; y: number; r: number; color: string } | null {
    const it = this.settings.enabled ? this.wolfItems.get(name) : undefined;
    return it ? { x: it.x, y: it.y, r: it.r, color: it.color } : null;
  }
  get enabled(): boolean {
    return this.settings.enabled;
  }

  private liveOpts(): LiveOptions {
    return { ...DEFAULT_LIVE_OPTIONS, subagentFadeSec: this.settings.subagentFadeSec, trailSec: this.settings.trailSec, maxTrails: this.mobile ? 100 : 200 };
  }

  private privateView = false;
  /** Private view: hover and pin cards show kind and wolf only (work-wolfpack-xH0rRtw). */
  setPrivate(on: boolean): void {
    this.privateView = on;
    this.requestFrame();
  }

  /** The workspaces each wolf works in (the pack graph's wolf-to-workspace `in` edges), from the roster. */
  setWolfWorkspaces(map: ReadonlyMap<string, readonly string[]>): void {
    this.wolfWorkspaces = new Map(map);
  }

  /** Each pack thread's workspace (its `in` edge) and the latest thread.focus-changed per thread (it overrides everything else). */
  setThreadWorkspaces(map: ReadonlyMap<string, string>): void {
    this.threadWs = new Map(map);
  }
  /** Each thread's (and sub-agent's) checkout from its summary `workspace` ({branch, path}), by thread id: the exact match for a branch row. */
  private threadCheckout = new Map<string, { branch?: string; path?: string }>();
  setThreadCheckouts(map: ReadonlyMap<string, { branch?: string; path?: string }>): void {
    this.threadCheckout = new Map(map);
    this.requestFrame();
  }
  setFocusWorkspace(threadId: string, workspace: string): void {
    this.focusWs.set(threadId, workspace);
    this.requestFrame();
  }

  /**
   * Threads and subagents that work now, with where their badge is drawn (work-wolfpack-YP16nuz). The workspace is the focus event's, else the
   * activity event's, else the pack graph's; none (the old hub) leaves it open and the branch match decides.
   */
  workingThreads(): WorkingThread[] {
    const out: WorkingThread[] = [];
    const s = this.state;
    for (const t of Object.values(s.threads)) {
      if (!t.active) continue;
      const it = this.threadItems.get(threadKey(t.wolf, t.id));
      if (!it || it.anchor) continue;
      out.push({
        key: it.key,
        id: t.id,
        workItem: t.feature,
        ws: this.focusWs.get(t.id) ?? t.workspace ?? this.threadWs.get(t.id),
        ...this.threadCheckout.get(t.id),
        pos: { x: it.x, y: it.y },
      });
    }
    for (const a of Object.values(s.subagents)) {
      if (a.finishedAt !== undefined) continue;
      const it = this.subItems.get(a.key);
      if (!it) continue;
      const parent = a.parentThreadId ? s.threads[threadKey(a.wolf, a.parentThreadId)] : undefined;
      out.push({
        key: a.key,
        id: a.ownThreadId ?? a.key,
        workItem: parent?.feature ?? a.workItem,
        subagent: a.name,
        parentThreadId: a.parentThreadId,
        ws: a.workspace,
        ...this.threadCheckout.get(a.ownThreadId ?? a.key),
        pos: { x: it.x, y: it.y },
      });
    }
    return out;
  }

  /** Working thread/subagent key -> the branch node it works on (set each frame by the canvas); a faint live line joins them. */
  private branchLinks: { key: string; node: string }[] = [];
  setBranchLinks(l: { key: string; node: string }[]): void {
    this.branchLinks = l;
  }

  /** The wolves' colour keys from the console roster (wolf.yaml `color`); a wolf without one gets its automatic colour. */
  setWolfColors(colors: ReadonlyMap<string, string>): void {
    let same = colors.size === this.wolfColors.size;
    if (same) for (const [n, c] of colors) if (this.wolfColors.get(n) !== c) same = false;
    if (same) return;
    this.wolfColors = new Map(colors);
    this.requestFrame();
  }

  /** The pointer is over this overlay thing (or nothing): its pill shows and the owner link follows. */
  setHover(key: string | null): void {
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    this.requestFrame();
  }

  /**
   * The wolf badges as screen discs for the label pass (labels under a badge hide). Fills `out` in place and returns how many, plus a
   * position signature quantised to 4 px so the label choice is not redone for sub-pixel float.
   */
  fillObstacles(out: LabelObstacle[], tr: { x: number; y: number; k: number }): { n: number; sig: number } {
    let n = 0;
    let sig = 0;
    for (const it of this.cachedItems) {
      if (it.anchor) continue;
      if (it.kind !== "wolf" && it.kind !== "feature") continue;
      const o = (out[n] ??= { sx: 0, sy: 0, r: 0 });
      o.sx = it.x * tr.k + tr.x;
      o.sy = it.y * tr.k + tr.y;
      o.r = it.r * tr.k + 3;
      sig = (sig * 31 + Math.round(o.sx / 4) * 7 + Math.round(o.sy / 4) * 13 + n) | 0;
      n++;
    }
    return { n, sig };
  }

  configure(s: OverlaySettings): void {
    const was = this.settings.enabled;
    const wasMemory = this.settings.memory;
    this.settings = s;
    if (wasMemory && !s.memory) this.kb = emptyKbLife(Date.now(), this.reduced);
    if (!s.enabled && was) {
      this.raw = emptyLiveState(Date.now());
      this.state = onlyWolves(this.raw, this.allowed);
      this.bodies.clear();
      this.bodyList.length = 0;
      this.need = "none";
    }
    this.requestFrame();
  }

  /** Draw a soft ring on a node / target / wolf (the activity feed's hover). `null` clears it. */
  setHighlight(h: OverlayHighlight | null): void {
    this.highlight = h;
    this.requestFrame();
  }

  /** The Wolves checklist: draw only these wolves (bodies, threads, subagents, trails, pulses); null = all. */
  setWolfFilter(names: readonly string[] | null): void {
    this.allowed = names === null ? null : new Set(names);
    this.state = onlyWolves(this.raw, this.allowed);
    this.arm();
    this.requestFrame();
  }

  /** Start from an already-reduced state (the shared feed was running before this graph mounted). */
  loadState(s: LiveState): void {
    if (this.settings.enabled && Object.keys(s.wolves).length > 0) {
      this.raw = s;
      this.state = onlyWolves(s, this.allowed);
    }
    this.arm();
    this.requestFrame();
  }

  /** The hub's pending queue: items not seen live join the Home orbit at once (a fresh page shows the real queue). */
  syncPending(items: readonly KbPendingItem[]): void {
    if (!this.settings.enabled || !this.settings.memory) return;
    const next = syncPendingKb({ ...this.kb, reduced: this.reduced }, items, Date.now());
    if (next === this.kb) return;
    this.kb = next;
    this.requestFrame();
  }

  /** Domains of the flights still waiting at Home for the curator. */
  waitingDomains(): string[] {
    return kbWaitingDomains(this.kb);
  }

  /** The hub's decisions: a waiting flight whose topic has one flies on to its result. */
  applyDecisions(decisions: readonly Decision[]): void {
    if (!this.settings.enabled || !this.settings.memory) return;
    const next = applyKbDecisions({ ...this.kb, reduced: this.reduced }, decisions, Date.now());
    if (next === this.kb) return;
    this.kb = next;
    this.requestFrame();
  }

  /** Forget the KB life (flights, topics, rings): the demo ended. */
  resetKb(): void {
    this.kb = emptyKbLife(Date.now(), this.reduced);
    this.requestFrame();
  }

  /** The log's hover / selection: a flying topic and / or the curator mark get a ring. */
  setKbFocus(f: KbFocus | null): void {
    this.kbFocus = f;
    this.requestFrame();
  }

  dispatch(a: LiveAction): void {
    if (!this.settings.enabled) return;
    if (a.type === "event" && this.settings.memory && isKbVerb(a.event.verb)) {
      this.kb = stepKbLife(reduceKbLife({ ...this.kb, reduced: this.reduced }, a.event, a.now), a.now);
      this.requestFrame();
    } else if (a.type === "tick" && this.settings.memory) this.kb = stepKbLife(this.kb, a.now);
    const sigBefore = liveSignature(this.state);
    const next = reduceLive(this.raw, a, this.liveOpts());
    if (next === this.raw) return; // nothing changed: no frame
    this.raw = next;
    this.state = onlyWolves(next, this.allowed);
    this.arm();
    if (a.type !== "tick" || liveSignature(next) !== sigBefore) this.requestFrame();
  }

  /** Start the 1 s housekeeping clock (expiry); paused while the tab is hidden. */
  start(): void {
    this.started = true;
    this.arm();
    if (!this.onVisible && typeof document !== "undefined" && typeof document.addEventListener === "function") {
      this.onVisible = () => {
        if (!document.hidden) this.requestFrame();
      }; // motion paused while hidden: wake the loop on return
      document.addEventListener("visibilitychange", this.onVisible);
    }
  }
  private onVisible: (() => void) | null = null;
  private started = false;
  /** The clock runs only while something can expire; with no live data there is no timer at all. */
  private arm(): void {
    if (!this.started || this.timer || !this.settings.enabled || !liveActive(this.state)) return;
    this.timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      this.dispatch({ type: "tick", now: Date.now() });
      if (!liveActive(this.state) && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    }, 1000);
  }
  stop(): void {
    this.started = false;
    if (this.onVisible && typeof document !== "undefined") document.removeEventListener?.("visibilitychange", this.onVisible);
    this.onVisible = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Anything left to animate (the renderer keeps its rAF loop alive only while this is true). */
  needsFrames(now: number): boolean {
    this.need = "none";
    if (!this.settings.enabled) return false;
    if (typeof document !== "undefined" && document.hidden) return false; // a hidden tab animates nothing; visibilitychange wakes the loop
    this.wall = Date.now();
    this.need = this.reduced ? this.classifyReducedNeed() : this.classifyNeed(now);
    return this.need !== "none";
  }

  /** Reduced motion: nothing moves, so only the state effects (working and needs-you rings, fading in place) ask for frames, at the slow rate. */
  private classifyReducedNeed(): FrameNeed {
    this.markWorking();
    if (this.workingSet.size > 0) return "slow";
    for (const w in this.state.wolves) if (this.state.wolves[w]!.needsYou) return "slow";
    return "none";
  }

  /** fast > float > slow. No spreads or Object.values here: this runs on every rAF. The idle float holds the loop (at its own, lower, rate) while any wolf is shown; it also carries the needs-you ring's breathing. */
  private classifyNeed(now: number): FrameNeed {
    const s = this.state;
    const kbRate = this.settings.memory ? kbLifeRate(this.kb, this.wall) : "none";
    if (this.highlight || s.pulses.length > 0 || kbRate === "fast") return "fast";
    const wall = this.wall;
    // Subagents darting to a target, launching from a hub or reeling back are fast motion; the wolves' slow roam is not.
    for (const b of this.subList)
      if (Math.abs(b.off.vx) + Math.abs(b.off.vy) > 0.4 || Math.abs(b.off.x) + Math.abs(b.off.y) > 1 || wall - b.born < LAUNCH_MS) return "fast";
    for (const g of this.groups.values()) if (Math.abs(g.vx) + Math.abs(g.vy) > 0.4 || Math.abs(g.x) + Math.abs(g.y) > 1) return "fast";
    for (const b of this.bodies.values()) if (b.mot.phase === "working" || b.mot.phase === "returning") return "fast";
    for (const r of this.repelList) if (Math.abs(r.rvx) + Math.abs(r.rvy) > 0.4) return "fast"; // badges bouncing off each other
    if (kbRate === "float") return "float"; // KB flights waiting or the curator shimmering: the low rate
    for (const w in s.wolves) return "float"; // any wolf at all
    const fade = this.settings.subagentFadeSec;
    // Trails and fades keep frames coming only while they are still visibly fading.
    for (const t of s.trails) if (this.trailRef.has(t.id) && trailAlpha(t, wall, this.settings.trailSec) > 0) return "slow";
    for (const id in s.subagents) {
      const a = s.subagents[id]!;
      if (a.finishedAt !== undefined && subagentAlpha(a, wall, fade) > 0.02) return "slow";
    }
    for (const id in s.threads) {
      const t = s.threads[id]!;
      if (t.active) continue;
      const al = threadAlpha(s, t, wall, fade);
      if (al > 0.02 && al < 1) return "slow"; // an idle thread is fading out
    }
    return "none";
  }

  /** Spread the wolves evenly on the anchor ring in name order; a no-op while the set of wolves is unchanged. */
  private layoutRing(wolves: Record<string, LiveWolf>): void {
    const names = Object.keys(wolves).sort();
    const key = names.join("\0");
    if (key === this.ringKey) return;
    this.ringKey = key;
    this.ringIdx.clear();
    this.ringCount = Math.max(1, names.length);
    names.forEach((n, i) => this.ringIdx.set(n, i));
  }

  private hashOf(name: string): number {
    let h = this.hashes.get(name);
    if (h === undefined) {
      h = nameHash(name);
      if (this.hashes.size > 2000) this.hashes.clear();
      this.hashes.set(name, h);
    }
    return h;
  }

  get hasAnything(): boolean {
    return this.settings.enabled && Object.keys(this.state.wolves).length > 0;
  }

  // ── physics + layout ──

  /** Wolves with an active thread or a running subagent, into `workingSet` (reused, no allocation per frame). */
  private markWorking(): void {
    const ws = this.workingSet;
    ws.clear();
    const s = this.state;
    for (const id in s.threads) if (s.threads[id]!.active) ws.add(s.threads[id]!.wolf);
    for (const id in s.subagents) if (s.subagents[id]!.finishedAt === undefined) ws.add(s.subagents[id]!.wolf);
  }

  step(now: number, dtSec: number, host: OverlayHost, kIn: number): void {
    const k = safeZoom(kIn);
    this.syncReplaced(host);
    if (!this.settings.enabled) return;
    this.kNow = k;
    // ONE wall clock per frame for the KB life: its events and phases are stamped with Date.now(), while rAF `now` is performance.now().
    this.wall = Date.now();
    this.kb = stepKbLife(this.kb, this.wall);
    const s = this.state;
    const { m } = scaleFor(k);
    const reduced = this.reduced;
    const bodies = this.bodyList;
    bodies.length = 0;
    this.markWorking();
    const wall = Date.now();
    const den = this.centreOf(host);
    const dt = Math.min(Math.max(dtSec, 0), 0.25);
    this.layoutRing(s.wolves);
    const T = LIVE_TUNING;
    // A body per wolf: the state machine (resting / working / lingering / returning) owns its position (live-den.ts).
    for (const name in s.wolves) {
      const w = s.wolves[name]!;
      let meta = this.wolfMeta.get(w.name);
      if (!meta || meta.w !== w) {
        meta = { w, dom: homeDomainOf(w), ang: (this.hashOf(w.name) % 360) * (Math.PI / 180) };
        this.wolfMeta.set(w.name, meta);
      }
      let b = this.bodies.get(w.name);
      // The Den's slot for this wolf: evenly round the den, still (the wolf floats off it by its other pulls; no timed orbit).
      const rest = restSlot(this.ringIdx.get(w.name) ?? 0, this.ringCount, 0, w.online, den, m, T, true);
      if (!b) {
        const at = this.saved.get(wolfSaveId(w.name)) ?? rest;
        b = { x: at.x, y: at.y, name: w.name, mot: newMotion(at.x, at.y), rep: newRepeller(), gid: this.nextGid++, placed: false };
        this.bodies.set(w.name, b);
      }
      bodies.push(b);
      this.restTmp.set(w.name, rest);
    }
    // Groups and sub-agents first (they exist before this frame's events pull them), then the events of new trails.
    this.stepGroups(host, m, dt, reduced, wall);
    this.ensureSubs(wall, m);
    this.consumeTrails(host, m, den, wall);
    // Each wolf's balance point: the weighted middle of its pulls, kept clear of the den and (evenly) of the other wolves.
    const goals = this.goalsScratch;
    goals.length = 0;
    for (const b of bodies) {
      const t = this.forceTarget(host, wall, b.name, this.restTmp.get(b.name)!, den, m);
      const g = this.settings.home ? keepClear(t, den, T.keepDenPx * m) : t;
      goals.push(g);
    }
    keepApart(goals, T.keepApartPx * m);
    bodies.forEach((b, i) => {
      const w = s.wolves[b.name]!;
      wolfStep(b.mot, wall, dt, { den, rest: goals[i]!, needsYou: w.needsYou, working: this.workingSet.has(b.name), reduced, tuning: T });
    });
    // A body that went non-finite or flew off the map snaps back to its goal, at rest (the wolf is never lost for good).
    bodies.forEach((b, i) => {
      const m0 = b.mot;
      if (Number.isFinite(m0.x) && Number.isFinite(m0.y) && Math.abs(m0.x) <= SANE_COORD && Math.abs(m0.y) <= SANE_COORD) return;
      const g = goals[i]!;
      const ok = Number.isFinite(g.x) && Number.isFinite(g.y) && Math.abs(g.x) <= SANE_COORD && Math.abs(g.y) <= SANE_COORD;
      m0.x = ok ? g.x : den.x;
      m0.y = ok ? g.y : den.y;
      m0.vx = 0;
      m0.vy = 0;
      b.rep.rx = 0;
      b.rep.ry = 0;
      b.rep.rvx = 0;
      b.rep.rvy = 0;
    });
    // Attached things are derived from their parent's position every frame (never integrated apart from it), so nothing is left behind.
    for (const b of bodies) {
      b.x = b.mot.x + b.rep.rx;
      b.y = b.mot.y + b.rep.ry;
      b.placed = true;
    }
    if (this.bodies.size > bodies.length)
      for (const name of [...this.bodies.keys()])
        if (!s.wolves[name]) {
          this.bodies.delete(name);
          this.wolfMeta.delete(name);
        }
    this.stepSubs(now, dt, host, m, reduced, wall);
    this.persist(false, wall);
    this.repelPass(dt, k, reduced);
    // Trails keep a reference to their actor (wolf, feature group or sub-agent), so the line follows it; `last` is the fallback once it is gone.
    for (const t of s.trails) {
      if (this.trailRef.has(t.id)) continue;
      let ref: TrailRef | null = null;
      if (t.subagentKey) {
        const b = this.subBodies.get(t.subagentKey);
        if (b) ref = { actor: "sub", key: t.subagentKey, last: { x: b.x, y: b.y } };
      } else if (t.featureKey) {
        const c = this.groupCentre.get(t.featureKey);
        if (c) ref = { actor: "chat", key: t.featureKey, last: { x: c.x, y: c.y } };
      } else {
        const b = this.bodies.get(t.wolf);
        if (b) ref = { actor: "wolf", key: t.wolf, last: { x: b.x, y: b.y } };
      }
      if (ref) this.trailRef.set(t.id, ref);
    }
    if (this.trailRef.size > s.trails.length + 50) {
      const live = new Set(s.trails.map((t) => t.id));
      for (const id of this.trailRef.keys()) if (!live.has(id)) this.trailRef.delete(id);
    }
  }

  /** Where a trail starts now: its actor's current position (the group's centre for the chat, the icon for a sub-agent), else where it last was. */
  private trailStart(t: LiveTrail): Pt | null {
    const r = this.trailRef.get(t.id);
    if (!r) return null;
    let centre: Pt = r.last;
    let icon: Pt | undefined;
    if (r.actor === "sub") icon = this.subItems.get(r.key);
    else if (r.actor === "chat") centre = this.featureItems.get(r.key) ?? r.last;
    else if (r.actor === "wolf") centre = this.wolfItems.get(r.key) ?? r.last;
    const o = trailOrigin(r.actor === "sub" ? "sub" : "chat", centre, icon);
    r.last.x = o.x;
    r.last.y = o.y;
    return r.last;
  }

  /**
   * New trails are the events: the wolf's own go to its state machine (a trip along den -> domains -> target), a feature chat pulls its
   * whole group, a sub-agent mostly stretches itself and the group only drifts. A feature's or sub-agent's work also keeps its wolf's
   * return clock fresh. Old trails (a page load replaying history) are ignored.
   */
  private consumeTrails(host: OverlayHost, m: number, den: Pt, wall: number): void {
    const s = this.state;
    const T = LIVE_TUNING;
    for (const t of s.trails) {
      if (this.seenTrails.has(t.id)) continue;
      this.seenTrails.add(t.id);
      if (wall - t.at > EVENT_MAX_AGE_MS) continue;
      const id = targetNodeId(t.target, (n) => host.hasNode(n));
      const tp = id ? host.nodePos(id) : null;
      const wb = this.bodies.get(t.wolf);
      if (!tp || !wb) continue;
      if (id && isFocusNode(id) && !t.subagentKey && !t.featureKey && (!t.threadId || threadKey(t.wolf, t.threadId) === `${t.wolf}/home`))
        this.focus.set(t.wolf, touchFocus(this.focus.get(t.wolf) ?? [], id, wall));
      const sub = t.subagentKey ? this.subBodies.get(t.subagentKey) : undefined;
      const subParent = sub?.parentKey ? s.threads[sub.parentKey] : undefined;
      const featureKey = t.featureKey ?? (subParent?.feature !== undefined ? sub!.parentKey : undefined);
      const g = featureKey ? this.groups.get(featureKey) : undefined;
      if (g && featureKey) {
        const home = this.groupHome.get(featureKey) ?? den;
        const actor = sub ? "sub" : "chat";
        const pull = pullFor(actor, home, sub ?? home, tp, T);
        g.gx = pull.group.x;
        g.gy = pull.group.y;
        g.until = wall + pull.group.holdSec * 1000;
        if (sub && pull.self) {
          sub.gx = pull.self.x;
          sub.gy = pull.self.y;
          sub.until = wall + pull.self.holdSec * 1000;
        }
        if (wb.mot.phase === "lingering" || wb.mot.phase === "working") wb.mot.lastEventAt = wall;
        continue;
      }
      if (sub) {
        const pull = pullFor("sub", tp, sub, tp, T);
        sub.gx = pull.self!.x;
        sub.gy = pull.self!.y;
        sub.until = wall + pull.self!.holdSec * 1000;
      }
      wolfEvent(wb.mot, wall, this.waypoints(host, tp, id, wb));
      wb.target = { x: tp.x, y: tp.y };
      wb.targetRPx = id ? (host.nodeRadius?.(id) ?? 0) : 0;
    }
    if (this.seenTrails.size > 600) {
      const live = new Set(s.trails.map((x) => x.id));
      for (const x of this.seenTrails) if (!live.has(x)) this.seenTrails.delete(x);
    }
  }

  /** The trip to the target: one straight leg to the spot beside it (a missing work node already resolved to its domain node as the target; that is the destination, not a stop). */
  private waypoints(host: OverlayHost, tp: Pt, nodeId: string | null, wb: Body): Pt[] {
    const nodeR = nodeId ? (host.nodeRadius?.(nodeId) ?? 0) : 0;
    return directTrip(tp, wb.mot, nodeR, badgeRadiusPx(this.mobileNow, LIVE_TUNING, "home") * OVERLAY_UNIT, LIVE_TUNING.parkGapPx * OVERLAY_UNIT, 1);
  }

  /** Soft-body repulsion (live-repel.ts) between every live badge; the offsets it moves are added to the positions on the NEXT frame's derivation. */
  private repelPass(dt: number, k: number, reduced: boolean): void {
    const T = LIVE_TUNING;
    const unit = OVERLAY_UNIT;
    const mob = this.mobileNow;
    const list = this.repelList;
    let n = 0;
    const homeR = badgeRadiusPx(mob, T, "home") * unit;
    const featR = badgeRadiusPx(mob, T, "feature") * unit;
    const subR = subRadiusPx(mob, T) * unit;
    for (const b of this.bodyList) {
      const r = b.rep;
      setRep(r, b.x, b.y, homeR, T.massHome, b.gid, T.repelRelax, Number.POSITIVE_INFINITY, 0, (this.hashOf(b.name) % 360) * (Math.PI / 180));
      const ph = b.mot.phase;
      if (b.target && b.targetRPx !== undefined && (ph === "lingering" || ph === "working")) {
        r.nx = b.target.x;
        r.ny = b.target.y;
        r.nr = b.targetRPx;
      }
      list[n++] = r;
    }
    for (const [key, g] of this.groups) {
      const c = this.groupCentre.get(key);
      if (!c) continue;
      const r = g.rep;
      setRep(r, c.x, c.y, featR, T.massFeature, g.gid, T.repelRelax, Number.POSITIVE_INFINITY, 0, (this.hashOf(key) % 360) * (Math.PI / 180));
      list[n++] = r;
    }
    for (const b of this.subList) {
      const r = b.rep;
      const gid = (b.parentKey ? this.groups.get(b.parentKey)?.gid : this.bodies.get(b.a.wolf)?.gid) ?? -1;
      setRep(r, b.x, b.y, subR, T.massSub, gid, T.repelSubRelax, T.repelSubMaxPx * unit, 0, (this.hashOf(b.a.key) % 360) * (Math.PI / 180));
      list[n++] = r;
    }
    list.length = n;
    repelStep(list, n, T, unit, dt, reduced);
  }

  /** The elastic offset of every feature group from its home (the hub position): pulled by its chat, snapping back when the hold ends. */
  private stepGroups(host: OverlayHost, m: number, dt: number, reduced: boolean, wall: number): void {
    const s = this.state;
    const T = LIVE_TUNING;
    this.groupCentre.clear();
    this.groupHome.clear();
    for (const key in s.threads) {
      const t = s.threads[key]!;
      if (t.feature === undefined) continue;
      let g = this.groups.get(key);
      if (!g) {
        g = { x: 0, y: 0, vx: 0, vy: 0, gx: 0, gy: 0, until: 0, rep: newRepeller(), gid: this.nextGid++ };
        this.groups.set(key, g);
      }
      if (wall > g.until) {
        g.gx = 0;
        g.gy = 0;
        // A handed-off feature leans a little toward the thread that opened it (the spring of its handoff edge), capped so the hub stays at its work node.
        // Only while the edge is drawn: the opener's thread item and the feature item both exist.
        const from = t.opener && this.featureItems.has(key) ? this.threadItems.get(t.opener) : undefined;
        const at = from && !reduced ? this.hubPos(t, host, m, { x: 0, y: 0 }) : undefined;
        if (from && at) {
          const dx = from.x - at.x;
          const dy = from.y - at.y;
          const d = Math.hypot(dx, dy);
          if (d > 1) {
            const pull = Math.min(HANDOFF_PULL_MAX * m, d * HANDOFF_PULL);
            g.gx = (dx / d) * pull;
            g.gy = (dy / d) * pull;
          }
        }
      }
      if (reduced) [g.x, g.y, g.vx, g.vy] = [g.gx, g.gy, 0, 0];
      else elasticStep(g, g.gx, g.gy, T.groupSpring / T.paceSec, 2, dt);
      const home = this.hubPos(t, host, m, { x: 0, y: 0 });
      this.groupHome.set(key, home);
      // A feature wolf on its work node IS that node: exactly centred on it, no chat pull, no handoff lean, no repulsion offset; it moves only with the node.
      if (this.hubNodeId(t, host)) {
        [g.x, g.y, g.vx, g.vy, g.gx, g.gy, g.rep.rx, g.rep.ry, g.rep.rvx, g.rep.rvy] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        this.groupCentre.set(key, home);
        continue;
      }
      this.groupCentre.set(key, { x: home.x + g.x + g.rep.rx, y: home.y + g.y + g.rep.ry });
    }
    if (this.groups.size > this.groupCentre.size) for (const key of [...this.groups.keys()]) if (!this.groupCentre.has(key)) this.groups.delete(key);
  }

  /** Where a feature hub sits (world, no float): beside its work node, else beside its domain node, else near its wolf's home domain / the centre. */
  private hubPos(t: LiveThread, host: OverlayHost, m: number, out: Pt): Pt {
    const nodeId = this.hubNodeId(t, host);
    const dom = this.wolfMeta.get(t.wolf)?.dom;
    const domPos = dom ? host.nodePos("dom:" + dom) : null;
    const p = (nodeId ? host.nodePos(nodeId) : null) ?? domPos ?? this.centreOf(host);
    if (nodeId) {
      // The hub IS its work node: exactly its position.
      out.x = p.x;
      out.y = p.y;
      return out;
    }
    const ang = (this.hashOf(t.id) % 360) * (Math.PI / 180);
    const d = HUB_FALLBACK_OFFSET * m;
    out.x = p.x + Math.cos(ang) * d;
    out.y = p.y + Math.sin(ang) * d;
    return out;
  }

  /** The work node a feature hub replaces (its `work:<short>` node), or null when that node is not on the graph. */
  private hubNodeId(t: LiveThread, host: OverlayHost): string | null {
    return hubWorkNodeId(t, (n) => host.hasNode(n), this.wolfMeta.get(t.wolf)?.dom);
  }

  private replaced = new Set<string>();
  private replacedTmp = new Set<string>();
  /** Tell the host which node dots the hubs replace; called only when that set differs from the last one told. */
  private syncReplaced(host: OverlayHost): void {
    if (!host.setReplacedNodes) return;
    const next = this.replacedTmp;
    next.clear();
    if (this.settings.enabled) {
      for (const id in this.state.threads) {
        const t = this.state.threads[id]!;
        if (t.feature === undefined) continue;
        const nid = this.hubNodeId(t, host);
        if (nid) next.add(nid);
      }
    }
    const cur = this.replaced;
    let same = next.size === cur.size;
    if (same)
      for (const id of next)
        if (!cur.has(id)) {
          same = false;
          break;
        }
    if (same) return;
    this.replaced = new Set(next);
    host.setReplacedNodes(this.replaced);
  }

  /** The parent key of a subagent: its feature thread, else its wolf. */
  private parentKeyOf(a: LiveSubagent): string {
    return a.parentThreadId ? threadKey(a.wolf, a.parentThreadId) : a.wolf;
  }

  /** A body for every subagent of the state (and none for the gone): born on its parent's ring. */
  private ensureSubs(wall: number, m: number): void {
    const s = this.state;
    for (const key in s.subagents) {
      const a = s.subagents[key]!;
      if (this.subBodies.has(key)) continue;
      const pk = this.parentKeyOf(a);
      this.subBodies.set(key, {
        rep: newRepeller(),
        x: 0,
        y: 0,
        off: { x: 0, y: 0, vx: 0, vy: 0 },
        gx: 0,
        gy: 0,
        until: 0,
        born: wall,
        ang: Number.NaN,
        pk,
        parentKey: s.threads[pk]?.feature !== undefined ? pk : undefined,
        a,
      });
    }
    for (const key of [...this.subBodies.keys()]) if (!s.subagents[key]) this.subBodies.delete(key);
    void m;
  }

  /**
   * Sub-agents sit evenly spaced on their parent's ring (a feature group's ring, else a ring round the wolf): slots by spawn order among the
   * running ones, the angle easing to its slot when a sibling comes or goes. A pull stretches the icon out on its elastic tether and it
   * snaps back to its slot when the hold ends. The position is parent + slot + offset each frame: it cannot be left behind.
   */
  /**
   * The wolf's balance point under the float model (live-wolf-float.ts): the weighted middle of the Den (its even slot round the den), its
   * feature wolves, its running sub-agents and the graph nodes its home thread touched within trailSec (their weight fades with the trail).
   */
  private forceTarget(host: OverlayHost, wall: number, name: string, rest: Pt, _den: Pt, _m: number): Pt {
    const T = LIVE_TUNING;
    const pulls = this.pullsScratch;
    pulls.length = 0;
    if (this.settings.home) pulls.push({ x: rest.x, y: rest.y, w: this.settings.homeSpring * T.pullDen });
    for (const f of this.featureItems.values()) if (f.wolf === name) pulls.push({ x: f.x, y: f.y, w: T.pullFeature });
    for (const b of this.subBodies.values())
      if (b.a.wolf === name && b.a.finishedAt === undefined) pulls.push({ x: b.x, y: b.y, w: this.settings.subPull * T.pullSub });
    const touched = this.focus.get(name);
    if (touched) {
      const ttl = this.settings.trailSec * 1000;
      const live = activeFocus(touched, wall, ttl);
      if (live.length < touched.length)
        this.focus.set(
          name,
          touched.filter((f) => live.includes(f.id)),
        );
      for (const f of touched) {
        if (!live.includes(f.id)) continue;
        const p = host.hasNode(f.id) ? host.nodePos(f.id) : null;
        if (p) pulls.push({ x: p.x, y: p.y, w: pullWeight(T.pullTarget, (wall - f.at) / 1000, this.settings.trailSec) });
      }
    }
    return balancePoint(pulls, rest);
  }

  /** Home's centre, never a runaway: the host's bbox centre can be NaN or far away while the sim rebuilds, and the wolves chase it (and get saved there). A bad one is ignored. */
  private centreOf(host: OverlayHost): Pt {
    const c = host.center();
    if (Number.isFinite(c.x) && Number.isFinite(c.y) && Math.abs(c.x) <= SANE_COORD && Math.abs(c.y) <= SANE_COORD) {
      this.goodCentre.x = c.x;
      this.goodCentre.y = c.y;
    }
    return this.denPin ?? this.goodCentre;
  }

  // ── dragging and saved positions ──

  /** Saved floating positions from the store (ids `home:<wolf>`, `feature:<workId>`); read when a wolf or feature first appears. */
  setSavedPositions(p: ReadonlyMap<string, Pt>): void {
    this.saved.clear();
    this.lastSaved.clear();
    this.denPin = null;
    this.denKnown = false;
    for (const [id, pt] of p) {
      if (id === DEN_PIN_ID && Number.isFinite(pt.x)) {
        this.denKnown = true;
        this.lastSaved.set(id, { x: pt.x === 1 ? 1 : 0, y: 0 });
        const at = p.get(DEN_POS_ID);
        if (pt.x === 1 && at && Number.isFinite(at.x) && Number.isFinite(at.y) && Math.abs(at.x) <= SANE_COORD && Math.abs(at.y) <= SANE_COORD) {
          this.denPin = { x: at.x, y: at.y };
          this.lastSaved.set(DEN_POS_ID, { x: at.x, y: at.y });
        }
        this.onDenMove?.();
        continue;
      }
      if (id.startsWith("home:") && Number.isFinite(pt.x) && Number.isFinite(pt.y) && Math.abs(pt.x) <= SANE_COORD && Math.abs(pt.y) <= SANE_COORD) {
        this.saved.set(id, { x: pt.x, y: pt.y });
        this.lastSaved.set(id, { x: pt.x, y: pt.y });
      }
    }
  }

  /** Whether an overlay thing can be grabbed: a home wolf only (a feature wolf is its work node: drag the node and both move). */
  canGrab(item: OverlayItem): boolean {
    return item.kind === "wolf";
  }

  /** Grab a wolf: it holds still under the pointer (a trip in progress is dropped; forces resume on release). */
  grab(item: OverlayItem): boolean {
    if (!this.canGrab(item)) return false;
    const b = this.bodies.get(item.key);
    if (!b) return false;
    b.mot.pinned = true;
    b.mot.vx = 0;
    b.mot.vy = 0;
    if (b.mot.phase !== "resting") {
      b.mot.phase = "resting";
      b.mot.path = [];
      b.mot.len = 0;
    }
    b.target = undefined;
    this.drag = { key: item.key };
    this.requestFrame();
    return true;
  }

  /** Move the grabbed wolf to this world point. */
  dragTo(x: number, y: number): void {
    const d = this.drag;
    if (!d) return;
    const b = this.bodies.get(d.key);
    if (!b) return;
    b.mot.x = x - b.rep.rx;
    b.mot.y = y - b.rep.ry;
    b.x = x;
    b.y = y;
    this.requestFrame();
  }

  /** True when a screen point is on the den icon. */
  denHitTest(sx: number, sy: number, tr: { x: number; y: number; k: number }, slop: number): boolean {
    if (!this.settings.enabled || !this.settings.home) return false;
    const c = this.denPin ?? this.goodCentre;
    return Math.hypot(c.x * tr.k + tr.x - sx, c.y * tr.k + tr.y - sy) <= this.denR * tr.k + slop;
  }

  /** The pinned den point, or null when it sits at its computed centre. */
  denPinned(): Pt | null {
    return this.denPin ? { ...this.denPin } : null;
  }

  /** Drag the den: it follows this world point. */
  dragDenTo(x: number, y: number): void {
    this.denPin = { x, y };
    this.onDenMove?.();
    this.requestFrame();
  }

  /** Let go of the den: it stays pinned where it is and the pin is saved. */
  dropDen(): void {
    if (!this.denPin) return;
    this.denKnown = true;
    this.persist(true);
    this.requestFrame();
  }

  /** Release a pinned den (true when it was pinned): it returns to its computed centre and the release is saved. */
  unpinDen(): boolean {
    if (!this.denPin) return false;
    this.denPin = null;
    this.onDenMove?.();
    this.persist(true);
    this.requestFrame();
    return true;
  }

  /** Let go: forces resume from the drop point, and the position is saved. */
  drop(): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    const b = this.bodies.get(d.key);
    if (b) releaseDrag(b.mot);
    this.persist(true);
    this.requestFrame();
  }

  get dragging(): boolean {
    return this.drag !== null;
  }

  /** The wolves' and feature wolves' positions by saved id (world). */
  private floatPositions(out: Map<string, Pt>): Map<string, Pt> {
    for (const b of this.bodies.values()) out.set(wolfSaveId(b.name), { x: b.mot.x, y: b.mot.y });
    if (this.denPin) out.set(DEN_POS_ID, { x: this.denPin.x, y: this.denPin.y });
    if (this.denKnown) out.set(DEN_PIN_ID, { x: this.denPin ? 1 : 0, y: 0 });
    return out;
  }

  /** Write the positions that moved since the last write: on a drop at once, otherwise every SAVE_EVERY_MS once nothing is held. */
  private persist(force: boolean, wall = Date.now()): void {
    if (!this.onPersist) return;
    if (!force && (this.drag || wall - this.lastSaveAt < SAVE_EVERY_MS)) return;
    this.lastSaveAt = wall;
    const now = this.floatPositions(new Map());
    const batch: Record<string, Pt> = {};
    let n = 0;
    for (const [id, p] of now) {
      const was = this.lastSaved.get(id);
      if (was && (id === DEN_PIN_ID ? was.x === p.x : Math.hypot(p.x - was.x, p.y - was.y) <= SAVE_MIN_MOVE)) continue;
      batch[id] = p;
      this.lastSaved.set(id, { x: p.x, y: p.y });
      n++;
    }
    if (n > 0) this.onPersist(batch);
  }

  private stepSubs(now: number, dt: number, host: OverlayHost, m: number, reduced: boolean, wall: number): void {
    const s = this.state;
    const T = LIVE_TUNING;
    const list = this.subList;
    list.length = 0;
    const groups = this.subGroups;
    recycleBuckets(groups, this.bucketPool);
    for (const key in s.subagents) {
      const b = this.subBodies.get(key);
      if (!b) continue;
      b.a = s.subagents[key]!;
      list.push(b);
      if (b.a.finishedAt !== undefined) continue;
      bucketOf(groups, b.pk, this.bucketPool).push(b);
    }
    for (const [pk, l] of groups) {
      l.sort((x, y) => x.born - y.born || (x.a.key < y.a.key ? -1 : 1));
      const slots = ringSlots({ x: 0, y: 0 }, 1, l.length, (this.hashOf(pk) % 360) * (Math.PI / 180));
      l.forEach((b, i) => {
        const want = Math.atan2(slots[i]!.y, slots[i]!.x);
        if (Number.isNaN(b.ang) || reduced) b.ang = want;
        else {
          let d = want - b.ang;
          d -= Math.PI * 2 * Math.round(d / (Math.PI * 2));
          b.ang += d * (1 - Math.exp(-dt * 4));
        }
      });
    }
    // The whole ring turns together (one revolution per orbitSec), from the wall clock: even spacing is kept, nothing to allocate.
    const phase = orbitPhase(wall, T.orbitSec, reduced);
    for (const b of list) {
      if (Number.isNaN(b.ang)) b.ang = (this.hashOf(b.a.key) % 360) * (Math.PI / 180);
      const taskNode = subagentTaskNodeId(b.a, s.threads[b.pk], (n) => host.hasNode(n), this.wolfMeta.get(b.a.wolf)?.dom);
      const tp = taskNode ? host.nodePos(taskNode) : null;
      const fc = tp ?? (b.parentKey ? this.groupCentre.get(b.parentKey) : undefined);
      const wb = this.bodies.get(b.a.wolf);
      const c = fc ?? wb ?? this.centreOf(host);
      const radius = subOrbitRadiusPx(this.mobileNow, T, fc ? "feature" : "home") * OVERLAY_UNIT;
      if (b.a.finishedAt !== undefined || wall > b.until) {
        b.gx = 0;
        b.gy = 0;
      }
      if (reduced) [b.off.x, b.off.y, b.off.vx, b.off.vy] = [b.gx, b.gy, 0, 0];
      else elasticStep(b.off, b.gx, b.gy, T.subSpring / T.paceSec, T.subDamping, dt);
      const a = b.ang + phase;
      b.x = c.x + Math.cos(a) * radius + b.off.x + b.rep.rx;
      b.y = c.y + Math.sin(a) * radius + b.off.y + b.rep.ry;
    }
    void now;
    void m;
  }

  /**
   * The graph node the camera flies to for a chat's thread: its feature node, else its bound task, else the wolf's domain; null when none is on the map.
   * `has` says which node ids are on the map.
   */
  threadFocusId(ref: AttachedRef, has: (nodeId: string) => boolean): string | null {
    const t = this.state.threads[threadKey(ref.wolf, ref.threadId)];
    return threadFocusNode(t, has, this.wolfMeta.get(ref.wolf)?.dom);
  }

  private cachedItems: OverlayItem[] = [];

  /** Wolves, thread satellites and subagent satellites at their current positions (world). */
  items(host: OverlayHost, kIn: number, now: number): OverlayItem[] {
    const k = safeZoom(kIn);
    const s = this.state;
    const out = this.itemsOut; // reused across frames: callers read it within the frame
    out.length = 0;
    const sc = scaleFor(k);
    const m = sc.m;
    const homeR = badgeRadiusPx(this.mobileNow, LIVE_TUNING, "home");
    const featR = badgeRadiusPx(this.mobileNow, LIVE_TUNING, "feature");
    const subR = subRadiusPx(this.mobileNow, LIVE_TUNING);
    const fade = this.settings.subagentFadeSec;
    const reduced = this.reduced;
    // Indexes built once per call: subagents by parent thread, visible threads by wolf.
    const subsByThread = this.subsByThread;
    recycleBuckets(subsByThread, this.bucketPool);
    for (const id in s.subagents) {
      const a = s.subagents[id]!;
      bucketOf(subsByThread, threadKey(a.wolf, a.parentThreadId ?? ""), this.bucketPool).push(a);
    }
    const threadsByWolf = this.threadsByWolf;
    recycleBuckets(threadsByWolf, this.bucketPool);
    for (const id in s.threads) {
      const t = s.threads[id]!;
      const alpha = threadAlpha(s, t, now, fade, subsByThread.get(threadKey(t.wolf, t.id)) ?? EMPTY_SUBS);
      if (alpha <= 0) continue;
      bucketOf(threadsByWolf, t.wolf, this.bucketPool).push({ t, alpha });
    }
    this.wolfItems.clear();
    this.threadItems.clear();
    this.featureItems.clear();
    this.featureByWork.clear();
    this.subItems.clear();
    this.markWorking();
    for (const name in s.wolves) {
      const w = s.wolves[name]!;
      const b = this.bodies.get(w.name);
      if (!b) continue;
      const color = wolfColorTokens(effectiveWolfColor({ name: w.name, color: this.wolfColors.get(w.name) }))[
        isLightHex(host.colors.hoverText) ? "dark" : "light"
      ].accent;
      // The idle float: a pure function of the clock, so every frame rate shows the same path.
      const fo = floatOffset(this.hashOf(w.name), now, FLOAT_WOLF_PX * m * (sc.compact ? FLOAT_COMPACT_AMP : 1) * (w.online ? 1 : FLOAT_OFFLINE_AMP), {
        reduced,
        slow: w.online ? 1 : FLOAT_OFFLINE_SLOW,
      });
      const wx = b.x + fo.dx;
      const wy = b.y + fo.dy;
      const wolfItem: OverlayItem = {
        kind: "wolf",
        key: w.name,
        wolf: w.name,
        x: wx,
        y: wy,
        r: homeR * OVERLAY_UNIT,
        alpha: w.online ? 1 : 0.6,
        needsYou: w.needsYou,
        online: w.online,
        working: w.online && this.workingSet.has(w.name),
        color,
        label: w.name,
      };
      out.push(wolfItem);
      this.wolfItems.set(w.name, wolfItem);
      const all = threadsByWolf.get(w.name) ?? [];
      // Non-feature threads anchor at the wolf icon itself (no separate dot; hidden when zoomed far out).
      const dots = sc.compact ? [] : all.filter((x) => !x.t.feature).sort((a, c) => (a.t.id < c.t.id ? -1 : 1));
      dots.forEach(({ t, alpha }) => {
        // A thread bound to a task whose node is on the map sits on that node; otherwise it orbits its wolf.
        const onTask = t.bound ? (hubWorkNodeId({ bound: t.bound }, (n) => host.hasNode(n), this.wolfMeta.get(t.wolf)?.dom) ?? null) : null;
        const taskPos = onTask ? host.nodePos(onTask) : null;
        const tx = taskPos ? taskPos.x : wx;
        const ty = taskPos ? taskPos.y : wy;
        const tkey = threadKey(t.wolf, t.id);
        const threadItem: OverlayItem = {
          kind: "thread",
          key: tkey,
          wolf: t.wolf,
          threadId: t.id,
          x: tx,
          y: ty,
          r: THREAD_DOT_R * m,
          alpha: (t.active ? 1 : 0.45) * alpha,
          needsYou: t.needsYou,
          online: w.online,
          working: t.active,
          color,
          label: t.title ?? threadSlugOf(t.wolf, t.id),
          anchor: !taskPos,
        };
        out.push(threadItem);
        this.threadItems.set(tkey, threadItem);
      });
      // A feature is a hub at its work node: a very slight float, working while its thread or any of its subagents is, dimmed when idle.
      for (const { t } of all) {
        if (!t.feature) continue;
        const tkey = threadKey(t.wolf, t.id);
        const pos = this.groupCentre.get(tkey) ?? this.hubPos(t, host, m, this.anchorTmp);
        const nodeId = this.hubNodeId(t, host) ?? undefined;
        let running = 0;
        for (const a of subsByThread.get(tkey) ?? []) if (a.finishedAt === undefined) running++;
        const working = t.active || running > 0;
        const hub: OverlayItem = {
          kind: "feature",
          key: tkey,
          wolf: t.wolf,
          threadId: t.id,
          x: pos.x,
          y: pos.y,
          r: featR * OVERLAY_UNIT,
          alpha: working ? 1 : 0.7,
          needsYou: t.needsYou,
          online: w.online,
          working,
          color,
          label: t.title ?? threadSlugOf(t.wolf, t.id),
          subCount: running,
          nodeId,
          nodeLabel: nodeId ? host.nodeLabel?.(nodeId) : undefined,
          progress: progressShare(nodeId ? host.featureProgress?.(nodeId) : null),
        };
        out.push(hub);
        this.threadItems.set(tkey, hub);
        this.featureItems.set(tkey, hub);
        this.featureByWork.set(workShortId(t.feature), hub);
      }
    }
    // Subagents roam the whole graph on their own physics bodies, with a small float on top.
    for (const id in s.subagents) {
      const a = s.subagents[id]!;
      const al = subagentAlpha(a, now, fade);
      const b = this.subBodies.get(a.key);
      if (!b || al <= 0.02) continue;
      const wi = this.wolfItems.get(a.wolf);
      const item: OverlayItem = {
        kind: "subagent",
        key: a.key,
        wolf: a.wolf,
        threadId: a.parentThreadId,
        x: b.x,
        y: b.y,
        r: subR * OVERLAY_UNIT,
        alpha: al,
        needsYou: false,
        online: wi?.online ?? true,
        color: subagentDotColor(a.workspace, host.groups?.() ?? [], wi?.color ?? host.colors.node),
        label: a.title ?? a.name,
      };
      out.push(item);
      this.subItems.set(a.key, item);
    }
    this.cachedItems = out;
    return out;
  }

  // ── drawing (world coordinates, camera already applied) ──

  /**
   * `now` is the renderer's monotonic clock (animation phase only). Everything stored in the state (idle and finish times, trails, pulses)
   * is epoch ms, so fades are computed from the wall clock here, never from `now`.
   */
  draw(ctx: CanvasRenderingContext2D, host: OverlayHost, kIn: number, now: number): void {
    const k = safeZoom(kIn);
    if (!this.settings.enabled || Object.keys(this.state.wolves).length === 0) return;
    ctx.save();
    try {
      this.drawBody(ctx, host, k, now, Date.now());
    } finally {
      ctx.restore(); // a throw mid-draw must not leave the canvas context unbalanced
    }
  }

  /** Replay with Live off: only the wolf badges, dimmed to `alpha` (no den, trails, threads, KB life or live effects). */
  drawWolvesOnly(ctx: CanvasRenderingContext2D, host: OverlayHost, kIn: number, now: number, alpha: number): void {
    if (!this.settings.enabled || Object.keys(this.state.wolves).length === 0) return;
    const k = safeZoom(kIn);
    ctx.save();
    try {
      for (const it of this.items(host, k, Date.now())) {
        if (it.kind !== "wolf") continue;
        ctx.globalAlpha = it.alpha * alpha;
        this.drawBadge(ctx, it, k, now, this.reduced);
      }
    } finally {
      ctx.restore();
    }
  }

  private drawBody(ctx: CanvasRenderingContext2D, host: OverlayHost, k: number, now: number, wall: number): void {
    const s = this.state;
    const I = this.settings.intensity;
    const reduced = this.reduced;
    const m = scaleFor(k).m;
    const items = this.items(host, k, wall);
    ctx.lineCap = "round";
    this.drawDen(ctx, host, k, now, wall, m, reduced);

    // Trails: the path the wolf took to the thing it touched, fading over trailSec.
    for (const t of s.trails) {
      if (reduced) break; // no travel trails under reduced motion
      const to = this.resolveTo(t.target, !t.subagentKey && !t.featureKey, host);
      const from = this.trailStart(t);
      if (!to || !from) continue;
      const age = 1 - trailAlpha(t, wall, this.settings.trailSec);
      const w = this.wolfItems.get(t.wolf);
      EFFECTS.trail!({
        ctx,
        x: from.x,
        y: from.y,
        toX: to.x,
        toY: to.y,
        r: 0,
        k,
        t: reduced ? Math.min(age, 0.6) : age,
        color: w?.color ?? host.colors.node,
        intensity: I,
        reduced,
      });
    }
    // Pulses on the touched node.
    for (const p of s.pulses) {
      const at = this.resolveTo(p.target, !p.subagentKey && !p.featureKey, host);
      if (!at) continue;
      const w = this.wolfItems.get(p.wolf);
      EFFECTS.pulse!({
        ctx,
        x: at.x,
        y: at.y,
        r: PULSE_R * m,
        k,
        t: Math.min(1, (wall - p.at) / DEFAULT_LIVE_OPTIONS.pulseMs),
        color: w?.color ?? host.colors.node,
        intensity: I,
        reduced,
      });
    }
    // A subagent leaving its hub: a small burst there, for LAUNCH_MS.
    if (!reduced) {
      for (const id in s.subagents) {
        const a = s.subagents[id]!;
        const b = this.subBodies.get(a.key);
        if (!b || wall - b.born >= LAUNCH_MS || a.finishedAt !== undefined) continue;
        const hub = this.featureItems.get(threadKey(a.wolf, a.parentThreadId ?? "")) ?? this.wolfItems.get(a.wolf);
        if (hub) EFFECTS.pulse!({ ctx, x: hub.x, y: hub.y, r: HUB_R * m * 0.9, k, t: (wall - b.born) / LAUNCH_MS, color: hub.color, intensity: I, reduced });
      }
    }
    // Links: wolf -> its thread dots, thread -> bound work item (faint), and a hairline tether from each subagent to its hub (or wolf).
    ctx.lineWidth = 1.2 / k;
    const compactNow = scaleFor(k).compact;
    // The wolf's tether to each of its feature hubs (one per shared feature), only while its badge is hovered.
    const hw = this.hoverKey?.startsWith("wolf:") ? this.hoverKey.slice(5) : null;
    for (const ft of featureTethers(s.threads, hw)) {
      const wolf = this.wolfItems.get(ft.wolf);
      const hub = this.featureItems.get(ft.key);
      if (wolf && hub) this.line(ctx, wolf, hub, rgba(wolf.color, (ft.hot ? 0.45 : 0.3) * hub.alpha));
    }
    for (const it of items) {
      if (it.kind === "thread") {
        const wolf = this.wolfItems.get(it.wolf);
        const t = s.threads[it.key];
        // A dot sitting on its feature's hub has the wolf's own link to that hub already: no second line over it.
        const feat = t?.feature
          ? this.featureByWork.get(workShortId(t.feature))
          : t?.bound?.kind === "work-item"
            ? this.featureByWork.get(workShortId(t.bound.id))
            : undefined;
        const onHub = !!feat && Math.abs(feat.x - it.x) < 0.5 && Math.abs(feat.y - it.y) < 0.5;
        if (wolf && !onHub && !it.anchor) this.line(ctx, wolf, it, rgba(it.color, 0.25 * it.alpha));
        if (t?.bound) {
          const p = this.resolveTo(t.bound, true, host);
          if (p) {
            ctx.setLineDash([2 / k, 3 / k]);
            this.line(ctx, it, p, rgba(it.color, 0.6 * it.alpha));
            ctx.setLineDash([]);
          }
        }
      } else if (it.kind === "subagent" && !compactNow) {
        const parent = this.featureItems.get(threadKey(it.wolf, it.threadId ?? "")) ?? this.wolfItems.get(it.wolf);
        if (
          parent &&
          Math.hypot(it.x - parent.x, it.y - parent.y) * k >
            subOrbitRadiusPx(this.mobileNow, LIVE_TUNING, this.featureItems.has(threadKey(it.wolf, it.threadId ?? "")) ? "feature" : "home") *
              OVERLAY_UNIT *
              k *
              1.5
        ) {
          ctx.lineWidth = 1 / k;
          this.line(ctx, parent, it, rgba(it.color, 0.35 * it.alpha));
          ctx.lineWidth = 1.2 / k;
        }
      }
    }
    // Working agent -> its branch node: a subtle live line, only while it works.
    for (const l of this.branchLinks) {
      const it = this.featureItems.get(l.key) ?? this.subItems.get(l.key) ?? this.threadItems.get(l.key);
      const to = host.nodePos(l.node);
      if (!it || !to) continue;
      ctx.save();
      ctx.lineWidth = 1 / k;
      ctx.globalAlpha *= 0.4 * it.alpha;
      this.line(ctx, it, to, it.color);
      ctx.restore();
    }
    // Handoff edges: home thread -> the feature thread it handed off, a faint solid spring line that stays while both are on the map.
    for (const e of handoffEdges(s)) {
      const a = this.threadItems.get(e.from);
      const b = this.featureItems.get(e.to);
      if (!a || !b) continue;
      ctx.save();
      ctx.lineWidth = 1.6 / k;
      this.line(ctx, a, b, rgba(b.color, 0.4 * Math.min(a.alpha, b.alpha)));
      ctx.restore();
    }
    // Zoomed out the thread dots are hidden: the link to the bound work item leaves the wolf itself.
    if (compactNow) {
      for (const id in s.threads) {
        const t = s.threads[id]!;
        const wolf = this.wolfItems.get(t.wolf);
        const p = t.bound && !t.feature ? this.resolveTo(t.bound, true, host) : null;
        if (!wolf || !p || threadAlpha(s, t, wall, this.settings.subagentFadeSec) <= 0) continue;
        ctx.setLineDash([2 / k, 3 / k]);
        this.line(ctx, wolf, p, rgba(wolf.color, 0.6));
        ctx.setLineDash([]);
      }
    }
    // A wolf at its node: a short faint tether between its badge and the node.
    for (const name in s.wolves) {
      const b = this.bodies.get(name);
      const wi = this.wolfItems.get(name);
      if (!b || !wi || !b.target || (b.mot.phase !== "lingering" && b.mot.phase !== "working")) continue;
      let onHub = false; // a feature hub there already has its own link
      for (const f of this.featureItems.values()) if (Math.abs(f.x - b.target.x) < 0.5 && Math.abs(f.y - b.target.y) < 0.5) onHub = true;
      if (onHub) continue;
      ctx.lineWidth = 1 / k;
      ctx.setLineDash([2 / k, 3 / k]);
      this.line(ctx, wi, b.target, rgba(wi.color, 0.35 * wi.alpha));
      ctx.setLineDash([]);
    }
    // Glyphs: wolves and feature threads are avatar badges; sub-agents small dots; thread satellites plain dots.
    for (const it of items) {
      ctx.globalAlpha = it.alpha;
      if (it.kind === "wolf" || it.kind === "feature") {
        this.drawBadge(ctx, it, k, now, reduced);
      } else if (it.kind === "thread" && !it.anchor) {
        ctx.beginPath();
        safeArc(ctx, it.x, it.y, it.r, 0, Math.PI * 2);
        ctx.fillStyle = rgba(it.color, it.working ? 1 : 0.7);
        ctx.fill();
        if (it.working) this.drawWorkingRing(ctx, it, k, now, reduced);
      } else if (it.kind === "subagent") {
        ctx.beginPath();
        safeArc(ctx, it.x, it.y, it.r, 0, Math.PI * 2);
        ctx.fillStyle = rgba(it.color, 1);
        ctx.fill();
        ctx.lineWidth = 1 / k;
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.stroke();
        // The white bot glyph, 62% of the disc.
        const gr = it.r * 0.62;
        ctx.save();
        ctx.translate(it.x - gr, it.y - gr);
        ctx.scale((gr * 2) / 24, (gr * 2) / 24);
        ctx.lineWidth = 2.2;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#ffffff";
        ctx.stroke(botGlyph());
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      if (it.needsYou && it.kind === "thread" && !it.anchor) {
        EFFECTS.ring!({ ctx, x: it.x, y: it.y, r: it.r, k, t: 0, color: AMBER, intensity: I, reduced, time: now, alpha: it.alpha });
      }
    }
    if (this.settings.enabled && this.settings.memory) {
      this.kbTargets = [];
      drawKbLife(ctx, this.kb, host, (n) => this.wolfItems.get(n), k, wall, reduced, this.kbFocus, m, this.kbTargets, this.centreOf(host));
    }
    this.drawPills(ctx, host, items, k);
    const hl = this.highlight;
    if (hl) {
      let at: Pt | null = null;
      let r = HL_R * m;
      let color = host.colors.hoverText;
      if (hl.wolf) {
        const it = this.wolfItems.get(hl.wolf);
        if (it) [at, r, color] = [it, it.r + HL_PAD * m, it.color];
      }
      if (!at) {
        const id = hl.nodeId && host.hasNode(hl.nodeId) ? hl.nodeId : hl.target ? targetNodeId(hl.target, (n) => host.hasNode(n)) : null;
        at = id ? host.nodePos(id) : null;
      }
      // A filed entry rings every node on its tree path (domain, sections, entry), up to the first one the map does not have.
      const treeIds = hl.target ? treePathOf(host.edgesOf?.() ?? [], hl.target, hl.sectionPath) : [];
      const gap = treeIds.findIndex((id) => !host.hasNode(id));
      for (const id of gap >= 0 ? treeIds.slice(0, gap) : treeIds) {
        const p = host.nodePos(id);
        if (!p || (at && p.x === at.x && p.y === at.y)) continue;
        ctx.beginPath();
        safeArc(ctx, p.x, p.y, HL_R * m * 0.8, 0, Math.PI * 2);
        ctx.lineWidth = 1.2 / k;
        ctx.strokeStyle = rgba(color, 0.55);
        ctx.stroke();
      }
      if (at) {
        const pulse = reduced ? 0 : 0.5 + 0.5 * Math.sin(now / 260);
        ctx.beginPath();
        safeArc(ctx, at.x, at.y, r + (pulse * 1.5) / k, 0, Math.PI * 2);
        ctx.fillStyle = rgba(color, 0.12);
        ctx.fill();
        ctx.lineWidth = 1.5 / k;
        ctx.strokeStyle = rgba(color, 0.8);
        ctx.stroke();
      }
    }
  }

  /**
   * The den (a placeholder home icon, swappable for the owner's art) and each wolf's tether to the den: faint at rest, a dashed
   * line while it works, strengthening to a solid one as it lingers.
   */
  private drawDen(ctx: CanvasRenderingContext2D, host: OverlayHost, k: number, now: number, wall: number, m: number, reduced: boolean): void {
    if (!this.settings.home) {
      this.denR = 0;
      return;
    }
    const T = LIVE_TUNING;
    const den = this.centreOf(host);
    const col = host.colors.label;
    ctx.save();
    ctx.lineWidth = 1.2 / k;
    for (const name in this.state.wolves) {
      const it = this.wolfItems.get(name);
      const b = this.bodies.get(name);
      if (!it || !b) continue;
      const act = b.mot.phase === "working" || b.mot.phase === "lingering";
      const s0 = tetherStrength(b.mot, wall, T);
      ctx.setLineDash(s0 < 0.5 && act ? [4 / k, 5 / k] : []);
      ctx.lineWidth = (1 + 3 * s0) / k;
      ctx.globalAlpha = it.online ? (act ? 0.2 + 0.7 * s0 : 0.2) : 0.08;
      this.line(ctx, den, it, rgba(it.color, 1));
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    const r = T.denRadiusPx * m;
    this.denR = r;
    ctx.beginPath();
    safeArc(ctx, den.x, den.y, r, 0, Math.PI * 2);
    ctx.fillStyle = rgba(host.colors.node, 0.25);
    ctx.fill();
    ctx.lineWidth = 1.5 / k;
    ctx.strokeStyle = rgba(col, 0.5);
    ctx.stroke();
    const gs = (r * 1.1) / 24;
    ctx.save();
    ctx.translate(den.x - 12 * gs, den.y - 12 * gs);
    ctx.scale(gs, gs);
    ctx.lineWidth = 2;
    ctx.strokeStyle = rgba(col, 0.85);
    ctx.stroke(homeGlyph());
    ctx.restore();
    ctx.restore();
  }

  /** Where a trail, pulse or bound link lands: the target's node; a wolf's own link to a feature lands on that feature's hub instead. */
  private resolveTo(target: LiveTarget, own: boolean, host: OverlayHost): Pt | null {
    if (own && target.kind === "work-item") {
      const f = this.featureByWork.get(workShortId(target.id));
      if (f) return f;
    }
    const id = targetNodeId(target, (n) => host.hasNode(n));
    return id ? host.nodePos(id) : null;
  }

  /** The avatar badge of a wolf or feature thread: a disc in the wolf's colour, a white wolf glyph, a quiet shadow and hairline border, and the one state ring hugging it. */
  /** The feature wolf's green progress ring: a faint track with the completed share swept clockwise from the top, just outside the state ring. */
  private drawProgressRing(ctx: CanvasRenderingContext2D, it: OverlayItem): void {
    const share = it.progress ?? 0;
    const T = LIVE_TUNING;
    // Its own radius, clear of the blue state ring (and past the sub-agent orbit's inner edge), a thick stroke and a visible track.
    const rr = (stateRingRadiusPx(this.mobileNow, T, "feature") + T.ringStrokePx * 2.6) * OVERLAY_UNIT;
    ctx.save();
    ctx.lineWidth = T.ringStrokePx * 1.5 * OVERLAY_UNIT;
    ctx.lineCap = "round";
    ctx.beginPath();
    safeArc(ctx, it.x, it.y, rr, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(74,222,128,0.35)";
    ctx.stroke();
    if (share > 0) {
      ctx.beginPath();
      safeArc(ctx, it.x, it.y, rr, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(share, 0.9999));
      ctx.strokeStyle = PROGRESS_GREEN;
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawBadge(ctx: CanvasRenderingContext2D, it: OverlayItem, k: number, now: number, reduced: boolean): void {
    const T = LIVE_TUNING;
    const st = badgeRing({ online: it.online, working: !!it.working, needsYou: it.needsYou }, T);
    const look = badgeLook(it.kind === "feature" ? "feature" : "home", T);
    const base = st.dim ? DIM_FILL : it.color;
    ctx.save();
    if (look.glowPx > 0 && !st.dim) {
      // The home wolf's quiet halo in its own colour.
      ctx.shadowColor = rgba(base, 0.6);
      ctx.shadowBlur = look.glowPx;
    } else {
      ctx.shadowColor = "rgba(0,0,0,0.28)";
      ctx.shadowBlur = 5;
      ctx.shadowOffsetY = 1.5;
    }
    ctx.beginPath();
    safeArc(ctx, it.x, it.y, it.r, 0, Math.PI * 2);
    ctx.fillStyle = rgba(base, look.fillAlpha);
    ctx.fill();
    ctx.restore();
    ctx.lineWidth = (look.border ? 1.4 : 1) * OVERLAY_UNIT;
    ctx.strokeStyle = look.border ? rgba(base, 1) : "rgba(255,255,255,0.45)";
    ctx.stroke();
    const wr = it.r * 0.62;
    ctx.save();
    ctx.translate(it.x - wr, it.y - wr);
    ctx.scale((wr * 2) / WOLF_HEAD_BOX, (wr * 2) / WOLF_HEAD_BOX);
    ctx.fillStyle = st.dim ? "rgba(255,255,255,0.8)" : "#ffffff";
    ctx.fill(wolfHeadPath(), "evenodd");
    ctx.restore();
    if (it.kind === "feature" && it.progress !== undefined) this.drawProgressRing(ctx, it);
    if (st.kind === "none") return;
    const rr = stateRingRadiusPx(this.mobileNow, T, it.kind === "feature" ? "feature" : "home") * OVERLAY_UNIT;
    const color = st.amber ? AMBER : it.color;
    ctx.lineCap = "round";
    if (st.kind === "arc") {
      const a0 = reduced ? -Math.PI / 2 - st.sweepRad / 2 : (now / 1000) * ((Math.PI * 2) / T.arcTurnSec) + (this.hashOf(it.key) % 628) / 100;
      ctx.beginPath();
      safeArc(ctx, it.x, it.y, rr, a0, a0 + st.sweepRad);
      ctx.lineWidth = T.ringStrokePx * OVERLAY_UNIT;
      ctx.strokeStyle = rgba(color, 0.95);
      ctx.stroke();
    } else {
      const pulse = st.pulse ? 0.7 + 0.3 * Math.sin(now / (reduced ? 900 : 450)) : 1; // a slow fade under reduced motion
      const a = ctx.globalAlpha;
      ctx.beginPath();
      safeArc(ctx, it.x, it.y, rr, 0, Math.PI * 2);
      ctx.globalAlpha = a * 0.2 * pulse;
      ctx.lineWidth = T.ringStrokePx * 2.4 * OVERLAY_UNIT;
      ctx.strokeStyle = rgba(color, 1);
      ctx.stroke();
      ctx.globalAlpha = a * pulse;
      ctx.lineWidth = T.ringStrokePx * OVERLAY_UNIT;
      ctx.stroke();
      ctx.globalAlpha = a;
    }
    ctx.lineCap = "butt";
  }

  /** The name pills under wolf badges: on hover and when zoomed in to the leaf label level. Screen-sized (11 px). */
  private drawPills(ctx: CanvasRenderingContext2D, host: OverlayHost, items: OverlayItem[], k: number): void {
    const close = (host.labelZoom?.() ?? 0) >= LABEL_LEVELS[3]!.minZoom;
    const hk = this.hoverKey;
    if (!close && !hk) return;
    if (!this.pillTheme || this.pillTheme.colors !== host.colors) this.pillTheme = { colors: host.colors, light: !isLightHex(host.colors.hoverText) };
    const lightSurface = this.pillTheme.light;
    ctx.save();
    ctx.font = `500 11px ${host.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const it of items) {
      if (it.kind !== "wolf") continue;
      if (hk !== "wolf:" + it.key && !close) continue;
      const raw = this.privateView ? it.wolf : it.label;
      const text = raw.length > 28 ? raw.slice(0, 27) + "…" : raw;
      let w = this.pillW.get(text);
      if (w === undefined) {
        w = ctx.measureText(text).width;
        if (this.pillW.size > 400) this.pillW.clear();
        this.pillW.set(text, w);
      }
      const pw = w + 16;
      const y0 = it.r * k + 5;
      ctx.save();
      ctx.translate(it.x, it.y);
      ctx.scale(1 / k, 1 / k);
      ctx.globalAlpha = Math.min(1, it.alpha + 0.2);
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(-pw / 2, y0, pw, 18, 9);
      else ctx.rect(-pw / 2, y0, pw, 18);
      ctx.fillStyle = lightSurface ? "rgba(255,255,255,0.84)" : "rgba(22,24,30,0.8)";
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(128,128,128,0.35)";
      ctx.stroke();
      ctx.fillStyle = lightSurface ? "#1b1d23" : "#f3f4f6";
      ctx.fillText(text, 0, y0 + 9.5);
      ctx.restore();
    }
    ctx.restore();
  }

  /** An active thread's soft pulsing ring and a short comet arc circling the dot; reduced motion: one static brighter ring. */
  private drawWorkingRing(ctx: CanvasRenderingContext2D, it: OverlayItem, k: number, now: number, reduced: boolean): void {
    ctx.lineWidth = 1.2 / k;
    if (reduced) {
      ctx.beginPath();
      safeArc(ctx, it.x, it.y, it.r * 1.9, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(it.color, (0.35 + 0.2 * Math.sin(now / 900)) * it.alpha); // fades in place, no movement
      ctx.stroke();
      return;
    }
    const ph = (((now / 1600 + (this.hashOf(it.key) % 100) / 100) % 1) + 1) % 1;
    ctx.beginPath();
    safeArc(ctx, it.x, it.y, it.r * (1.5 + 1.0 * ph), 0, Math.PI * 2);
    ctx.strokeStyle = rgba(it.color, 0.5 * (1 - ph) * it.alpha);
    ctx.stroke();
    const a0 = now / 650 + (this.hashOf(it.key) % 628) / 100;
    ctx.beginPath();
    safeArc(ctx, it.x, it.y, it.r * 1.9, a0, a0 + 1.1);
    ctx.strokeStyle = rgba(it.color, 0.75 * it.alpha);
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.lineCap = "butt";
  }

  private line(ctx: CanvasRenderingContext2D, a: Pt, b: Pt, style: string): void {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = style;
    ctx.stroke();
  }

  // ── interaction ──

  /** The overlay thing under a screen point, or null. `slop` is the screen-px pick pad (bigger for touch). */
  hitTest(sx: number, sy: number, tr: { x: number; y: number; k: number }, slop: number): OverlayHit | null {
    if (!this.settings.enabled) return null;
    let best: OverlayHit | null = null;
    let bestD = Infinity;
    const prio: Record<OverlayKind, number> = { subagent: 0, thread: 1, feature: 1, wolf: 3, kb: 4 };
    for (const it of this.cachedItems) {
      if (it.anchor) continue;
      const px = it.x * tr.k + tr.x;
      const py = it.y * tr.k + tr.y;
      const d = Math.hypot(px - sx, py - sy) - it.r * tr.k;
      const reach = slop + (it.kind === "wolf" ? 2 : 0);
      if (d > reach) continue;
      const score = d + prio[it.kind] * 0.01;
      if (score < bestD) {
        bestD = score;
        best = { item: it, ring: it.needsYou && d > -2, sx: px, sy: py };
      }
    }
    if (best) return best;
    if (this.settings.memory) {
      let kd = Infinity;
      for (const t of this.kbTargets) {
        const px = t.x * tr.k + tr.x;
        const py = t.y * tr.k + tr.y;
        const d = Math.hypot(px - sx, py - sy) - t.r * tr.k;
        if (d > slop || d >= kd) continue;
        kd = d;
        const item: OverlayItem = {
          kind: "kb",
          key: t.key,
          wolf: "",
          x: t.x,
          y: t.y,
          r: t.r,
          alpha: 1,
          needsYou: false,
          online: true,
          color: "",
          label: t.text,
        };
        best = { item, ring: false, sx: px, sy: py };
      }
    }
    return best;
  }

  /** The first thread of `wolf` (or any wolf) that waits for the owner, for the ring click. */
  needsYouThread(wolf: string, threadId?: string): { wolf: string; threadId: string } | null {
    const ts = Object.values(this.state.threads).filter((t) => t.needsYou && t.wolf === wolf);
    const t = ts.find((x) => x.id === threadId) ?? ts[0];
    return t ? { wolf: t.wolf, threadId: t.id } : null;
  }

  /** The card text for a hit (name, online, current thread, bound item; thread title and bound item; subagent name and parent). */
  cardFor(hit: OverlayHit): OverlayCard {
    const s = this.state;
    const p = this.privateView;
    const it = hit.item;
    if (it.kind === "kb") return { title: redact(it.label, p), lines: [] };
    if (it.kind === "wolf") {
      const w = s.wolves[it.wolf];
      const t = w?.activeThreadId ? s.threads[threadKey(it.wolf, w.activeThreadId)] : undefined;
      let features = 0;
      let subs = 0;
      for (const id in s.threads) if (s.threads[id]!.wolf === it.wolf && s.threads[id]!.feature !== undefined) features++;
      for (const id in s.subagents) if (s.subagents[id]!.wolf === it.wolf && s.subagents[id]!.finishedAt === undefined) subs++;
      const lines = [!w?.online ? "Offline" : it.working ? "Online · working" : "Online", `Open features: ${features}`, `Running subagents: ${subs}`];
      if (w?.needsYou) lines.push("Waiting for you");
      return { title: it.label, lines, action: t ? { kind: "open-thread", label: "Open thread", wolf: it.wolf, threadId: t.id } : undefined };
    }
    if (it.kind === "feature") {
      const t = s.threads[it.key];
      const lines = [`Wolf: ${it.wolf}`, it.working ? "Working" : "Idle", `Subagents: ${it.subCount ?? 0}`];
      if (it.nodeLabel && !p) lines.unshift(`Work item: ${it.nodeLabel}`);
      if (t?.waiting) lines.push(`Queued: ${t.waiting}`);
      if (t?.step) lines.push(`Step: ${t.step}`);
      if (t?.needsYou) lines.push("Waiting for you");
      return {
        title: redact(it.label, p),
        lines,
        action: { kind: t?.needsYou ? "answer" : "open-thread", label: t?.needsYou ? "Answer in chat" : "Open thread", wolf: it.wolf, threadId: it.threadId },
      };
    }
    if (it.kind === "thread") {
      const t = s.threads[it.key];
      const lines = [t?.waiting ? `Queued: ${t.waiting}` : t?.active ? "Active" : "Idle"];
      if (t?.step) lines.push(`Step: ${t.step}`);
      if (t?.bound && !p) lines.push(`Working on: ${t.bound.title ?? t.bound.id}`);
      if (t?.needsYou)
        return {
          title: redact(it.label, p),
          lines: [...lines, "Waiting for you"],
          action: { kind: "answer", label: "Answer in chat", wolf: it.wolf, threadId: it.threadId },
        };
      return {
        title: redact(it.label, p),
        lines: [`Wolf: ${it.wolf}`, ...lines],
        action: { kind: "open-thread", label: "Open thread", wolf: it.wolf, threadId: it.threadId },
      };
    }
    if (it.kind === "subagent") {
      const parent = it.threadId ? s.threads[threadKey(it.wolf, it.threadId)] : undefined;
      const target = s.subagents[it.key]?.target;
      const lines = [`Subagent of ${it.wolf}`];
      if (target && !p) lines.push(`Target: ${target.title ?? target.id}`);
      if (parent && !p) lines.push(`Parent: ${parent.title ?? threadSlugOf(parent.wolf, parent.id)}`);
      return {
        title: redact(it.label, p),
        lines,
        action: it.threadId ? { kind: "open-thread", label: "Open parent thread", wolf: it.wolf, threadId: it.threadId } : undefined,
      };
    }
    return { title: redact(it.label, p), lines: [] };
  }
}
