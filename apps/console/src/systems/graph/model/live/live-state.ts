/**
 * LIVE OVERLAY STATE (pure, no DOM): turns hub activity (`pack.activity` events, presence snapshots, clock ticks) into what the graph
 * overlay draws: wolves, thread and subagent satellites, pulses, fading trails, needs-you rings and the "you" node.
 *
 * Time: the browser's own clock (`now`, passed in every action) drives all expiry. An event expires `ttlMs` after it ARRIVED, a snapshot
 * entry after its remaining hub-side life (`expiresAt - snapshot.at`), so hub/browser clock skew never matters.
 * Privacy: only ids, kinds and short titles are kept, exactly what the event carries.
 */
import type { ActivityEvent, PresenceSnapshot } from "@wolfpack/protocol";
import { threadKey } from "../../../../shared/activity-feed/thread-key.ts";
import { featureOfThread } from "../../../../shared/activity-feed/feature-of-thread.ts";

export interface LiveOptions {
  /** A finished subagent stays visible this long (default 15 s). */
  subagentFadeSec: number;
  /** A trail line fades out over this long (default 15 s). */
  trailSec: number;
  /** Trails kept at most; the oldest are dropped (default 200). */
  maxTrails: number;
  /** A pulse lives this long (ms). */
  pulseMs: number;
}
export const DEFAULT_LIVE_OPTIONS: LiveOptions = { subagentFadeSec: 15, trailSec: 15, maxTrails: 200, pulseMs: 2600 };

/** One row of the console's thread roster (every wolf's threads), as far as the map needs it. */
export interface RosterThread {
  wolf: string;
  id: string;
  title?: string;
  closed?: boolean;
  openerThreadId?: string;
  /** The work item the thread is bound to (the pack graph has no feature id in thread ids): a `feature-*` thread bound to one is that feature. */ bound?: {
    kind: string;
    id: string;
  };
}
export interface LiveTarget {
  kind: string;
  id: string;
  domain?: string;
  title?: string;
}

export interface LiveWolf {
  name: string;
  /** Any non-expired event. Offline wolves stay (dimmed at home). */
  online: boolean;
  expiresAt: number;
  lastTarget?: LiveTarget;
  /** The thread the wolf is currently active on. */
  activeThreadId?: string;
  needsYou: boolean;
  /** A wolf-level needs-you with no thread behind it; kept until `answered`, expiry or the wolf going offline. */
  needsYouThreadless?: boolean;
  /** Target-domain frequency, for the home-domain fallback. */
  domainCounts: Record<string, number>;
}
export interface LiveThread {
  id: string;
  wolf: string;
  title?: string;
  active: boolean;
  /** When the thread last went idle (it fades out from there, like a finished subagent). */
  idleAt?: number;
  bound?: LiveTarget;
  needsYou: boolean;
  expiresAt: number;
  /** The full work id (`work-<domain>-<id>`) when this thread is a feature thread: it is drawn as a badge at that work item, not as a dot. */
  feature?: string;
  /** The workspace the last activity event of this thread named (thread-active may carry it). */
  workspace?: string;
  /** Seeded from the console's thread roster: stays (dimmed) until the roster drops or archives the thread, whatever the presence says. */
  seeded?: true;
  /** Thread key of the thread that handed this feature thread off (from the roster's openerThreadId). */
  opener?: string;
  /** F11, from the workerd presence report: messages waiting in the wolf's submit queue and the current step label. Absent until a report names the thread. */
  waiting?: number;
  step?: string;
}

/** A thread's fields from the hub's presence report, joined into a snapshot by the presence API (ids and counts only). */
export interface ThreadReport {
  wolf: string;
  id: string;
  waiting?: number;
  step?: string;
  task?: string;
}
export interface LiveSubagent {
  key: string;
  name: string;
  wolf: string;
  parentThreadId?: string;
  /** The work item (full id) it serves: its brief's first work id, else its parent's bound item; a bind of its own replaces it. */
  workItem?: string;
  title?: string;
  /** The workspace of its parent thread (the event's, else the parent thread's last known one). */
  workspace?: string;
  /** Set when `subagent-finished` arrived (fades from there). */
  finishedAt?: number;
  expiresAt: number;
  /** The subagent's own wolfd thread id (the join key between wolfd's events and the hub's derived ones, which carry no parent). */
  ownThreadId?: string;
  /** The last thing it touched, and when that event arrived (browser ms): the map sends the subagent there. */
  target?: LiveTarget;
  targetAt?: number;
}
export interface LiveTrail {
  id: string;
  wolf: string;
  threadId?: string;
  target: LiveTarget;
  verb: string;
  at: number;
  /** Where the line starts: a subagent (its key), a feature thread (its thread key), else the wolf. */
  subagentKey?: string;
  featureKey?: string;
}
interface LivePulse {
  id: string;
  wolf: string;
  target: LiveTarget;
  verb: string;
  at: number;
  subagentKey?: string;
  featureKey?: string;
}
interface LiveOwner {
  viewing?: LiveTarget;
  expiresAt: number;
}

export interface LiveState {
  wolves: Record<string, LiveWolf>;
  threads: Record<string, LiveThread>;
  subagents: Record<string, LiveSubagent>;
  trails: LiveTrail[];
  pulses: LivePulse[];
  owner: LiveOwner | null;
  now: number;
}

export type LiveAction =
  | { type: "event"; event: ActivityEvent; now: number }
  | { type: "snapshot"; snapshot: PresenceSnapshot; reports?: readonly ThreadReport[]; now: number }
  | { type: "roster"; wolves: readonly string[]; now: number }
  | { type: "threads"; threads: readonly RosterThread[]; now: number }
  | { type: "resync"; now: number }
  | { type: "tick"; now: number };

/** Fallback when the thread roster is unavailable: an idle feature thread stays on the map this long after it went idle (the hub keeps idle presence for only 60 s; there is no archive event). Roster-seeded features do not expire. */
const FEATURE_IDLE_MS = 30 * 60_000;

/** Put each report's waiting/step on its thread and, for a thread bound to nothing, its task as the bound work item (so the existing work tether finds it). Reports for unknown threads are ignored. */
function joinReports(s: LiveState, reports: readonly ThreadReport[] | undefined): LiveState {
  if (!reports?.length) return s;
  let threads = s.threads;
  for (const r of reports) {
    const key = threadKey(r.wolf, r.id);
    const t = threads[key];
    if (!t) continue;
    threads = {
      ...threads,
      [key]: {
        ...t,
        ...(r.waiting ? { waiting: r.waiting } : {}),
        ...(r.step ? { step: r.step } : {}),
        ...(r.task && !t.bound ? { bound: { kind: "work-item", id: r.task } } : {}),
      },
    };
  }
  return threads === s.threads ? s : { ...s, threads };
}

/**
 * The wolf→feature-hub tethers to draw: one per wolf and feature (threads sharing a feature share the hub), in a stable order, only for the hovered wolf (`null`: none; the tethers show just while the pointer is on that wolf's badge).
 * `key` is the first such thread's key (the hub the overlay found it at); `hot` when any of them is active or needs you.
 */
export function featureTethers(
  threads: Record<string, LiveThread>,
  hoveredWolf: string | null,
): { wolf: string; feature: string; key: string; hot: boolean }[] {
  const out = new Map<string, { wolf: string; feature: string; key: string; hot: boolean }>();
  if (hoveredWolf === null) return [];
  for (const key of Object.keys(threads).sort()) {
    const t = threads[key]!;
    if (!t.feature || t.wolf !== hoveredWolf) continue;
    const id = `${t.wolf}\n${workShortId(t.feature)}`;
    const hot = t.active || t.needsYou;
    const prev = out.get(id);
    if (prev) prev.hot ||= hot;
    else out.set(id, { wolf: t.wolf, feature: t.feature, key, hot });
  }
  return [...out.values()];
}

/** The short work id the graph keys its `work:` nodes by. */
export const workShortId = (id: string): string => /^work-[a-z0-9]+-(.+)$/i.exec(id)?.[1] ?? id;

/** The Wolves checklist: keep only the ticked wolves' bodies, threads, subagents, trails and pulses. Pure; the same state for null (all). The owner and time stay. */
export function onlyWolves(s: LiveState, allowed: ReadonlySet<string> | null): LiveState {
  if (allowed === null) return s;
  const keep = <T extends { wolf: string }>(r: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(r).filter(([, v]) => allowed.has(v.wolf)));
  return {
    ...s,
    wolves: Object.fromEntries(Object.entries(s.wolves).filter(([k]) => allowed.has(k))),
    threads: keep(s.threads),
    subagents: keep(s.subagents),
    trails: s.trails.filter((t) => allowed.has(t.wolf)),
    pulses: s.pulses.filter((p) => allowed.has(p.wolf)),
  };
}

export const emptyLiveState = (now = 0): LiveState => ({ wolves: {}, threads: {}, subagents: {}, trails: [], pulses: [], owner: null, now });

/** Verbs that land on a work item only (never fall back to its domain node). */
const WORK_VERBS = new Set(["work-touch", "work-handoff", "work-reviewed"]);

/** Persistent handoff edges: opener thread key -> the feature thread it handed off (from the roster). */
export function handoffEdges(s: LiveState): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const [key, t] of Object.entries(s.threads)) if (t.opener && t.feature !== undefined && t.opener !== key) out.push({ from: t.opener, to: key });
  return out;
}

const TRAIL_VERBS = new Set(["kb-read", "kb-write", "contribution", "shipped", "bound", "work-touch", "work-handoff", "work-reviewed"]);
const KNOWN_VERBS = new Set([
  "thread-active",
  "thread-idle",
  "bound",
  "unbound",
  "subagent-spawned",
  "subagent-finished",
  "kb-read",
  "kb-write",
  "contribution",
  "shipped",
  "needs-you",
  "answered",
  "owner-viewing",
  "wolf-online",
  "wolf-offline",
  "work-touch",
  "work-handoff",
  "work-reviewed",
]);

const targetOf = (e: ActivityEvent): LiveTarget | undefined =>
  e.target ? { kind: e.target.kind, id: e.target.id, domain: e.target.domain ?? e.domain, title: e.target.title } : undefined;

function wolfEntry(s: LiveState, name: string): LiveWolf {
  return s.wolves[name] ?? { name, online: false, expiresAt: 0, needsYou: false, domainCounts: {} };
}

/** The wolf's home domain: its event domains' most frequent value, else undefined (a wolf with no events yet has no home domain). */
export function homeDomainOf(w: LiveWolf | undefined): string | undefined {
  let best: string | undefined;
  let n = 0;
  for (const [d, c] of Object.entries(w?.domainCounts ?? {})) if (c > n) [best, n] = [d, c];
  return best;
}

/**
 * 0..1 opacity of a thread: 1 while active, bound, waiting on you or with a running subagent; an idle unbound thread fades linearly to 0
 * over the fade window, counted from the later of going idle and its last subagent finishing.
 */
export function threadAlpha(s: LiveState, t: LiveThread, now: number, fadeSec: number, subs?: readonly LiveSubagent[]): number {
  if (t.active || t.bound !== undefined || t.needsYou || t.feature !== undefined) return 1; // a feature stays until its (long) expiry
  let from = t.idleAt;
  // `subs` (this thread's subagents, when the caller has them indexed) saves a scan of every subagent per thread.
  for (const a of subs ?? Object.values(s.subagents)) {
    if (!subs && (a.wolf !== t.wolf || a.parentThreadId !== t.id)) continue;
    if (a.finishedAt === undefined) return 1;
    from = Math.max(from ?? -Infinity, a.finishedAt);
  }
  if (from === undefined) return 0;
  return fadeSec <= 0 ? 0 : Math.max(0, 1 - (now - from) / (fadeSec * 1000));
}

/** Threads worth drawing: active, bound, waiting on you, with a running subagent, or idle and still fading out. */
export function visibleThreads(s: LiveState, fadeSec = DEFAULT_LIVE_OPTIONS.subagentFadeSec, now = s.now): LiveThread[] {
  return Object.values(s.threads).filter((t) => threadAlpha(s, t, now, fadeSec) > 0);
}

/** 0..1 opacity of a subagent: 1 while running, linear fade to 0 over the fade window after it finished. */
export function subagentAlpha(a: LiveSubagent, now: number, fadeSec: number): number {
  if (a.finishedAt === undefined) return 1;
  return fadeSec <= 0 ? 0 : Math.max(0, 1 - (now - a.finishedAt) / (fadeSec * 1000));
}

/** 0..1 opacity of a trail over its life. */
export function trailAlpha(t: LiveTrail, now: number, trailSec: number): number {
  return trailSec <= 0 ? 0 : Math.max(0, 1 - (now - t.at) / (trailSec * 1000));
}

function withWolfNeeds(s: LiveState): LiveState {
  const need = new Set<string>();
  for (const t of Object.values(s.threads)) if (t.needsYou) need.add(t.wolf);
  let wolves = s.wolves;
  for (const w of Object.values(s.wolves)) {
    // Thread-level needs follow their threads; the wolf-level one lives in its own flag.
    const next = need.has(w.name) || w.needsYouThreadless === true;
    if (next !== w.needsYou) wolves = { ...wolves, [w.name]: { ...w, needsYou: next } };
  }
  return wolves === s.wolves ? s : { ...s, wolves };
}

function addTrail(s: LiveState, tr: LiveTrail, p: LivePulse, o: LiveOptions): LiveState {
  let trails = [...s.trails, tr];
  if (trails.length > o.maxTrails) trails = trails.slice(trails.length - o.maxTrails);
  return { ...s, trails, pulses: [...s.pulses, p].slice(-100) };
}

function applyEvent(s: LiveState, e: ActivityEvent, now: number, o: LiveOptions, snapshotLife?: number): LiveState {
  if (!KNOWN_VERBS.has(e.verb)) return s;
  const life = snapshotLife ?? e.ttlMs;
  const expiresAt = now + life;
  const fresh = snapshotLife === undefined; // live events draw pulses and trails; snapshot entries only restore state
  const wolfName = e.actor.wolf;
  let st: LiveState = { ...s, now };

  if (e.verb === "owner-viewing") {
    const t = targetOf(e);
    return { ...st, owner: { viewing: t, expiresAt } };
  }
  if (e.actor.kind === "hub") {
    // The hub's curator / system commits draw nothing here: the filed entry's nerve pulse down the tree edges (kb-life) is its only visual.
    return st;
  }
  if (!wolfName) return st;

  const target = targetOf(e);
  const w0 = wolfEntry(st, wolfName);
  const counts = { ...w0.domainCounts };
  const dom = target?.domain ?? e.domain;
  if (dom && fresh) counts[dom] = (counts[dom] ?? 0) + 1;
  let wolf: LiveWolf = { ...w0, online: true, expiresAt: Math.max(w0.expiresAt, expiresAt), domainCounts: counts };
  // A subagent's own thread id is not a thread on the map: it hangs off its parent thread.
  const isSub = e.actor.kind === "subagent";
  // A subagent is joined by its own thread id: wolfd's events name its title and parent, the hub's derived ones its agent and no parent.
  let prevSub: LiveSubagent | undefined;
  if (isSub && e.actor.threadId)
    for (const a of Object.values(st.subagents))
      if (a.wolf === wolfName && a.ownThreadId === e.actor.threadId) {
        prevSub = a;
        break;
      }
  const threadId = isSub ? (e.actor.parentThreadId ?? prevSub?.parentThreadId) : (e.actor.threadId ?? e.actor.parentThreadId);
  const subKey = (name: string) => prevSub?.key ?? `${threadKey(wolfName, threadId ?? "")}/${name}`;
  const ownThreadId = isSub ? e.actor.threadId : undefined;
  const tKey = threadId ? threadKey(wolfName, threadId) : undefined;
  const thread0 = tKey ? st.threads[tKey] : undefined;
  const mkThread = (): LiveThread => thread0 ?? { id: threadId!, wolf: wolfName, active: false, needsYou: false, expiresAt };
  const putThread = (t: LiveThread) => {
    st = {
      ...st,
      threads: {
        ...st.threads,
        [tKey!]: { ...t, feature: featureOfThread(t.id, t.bound), expiresAt: Math.max(t.expiresAt, expiresAt), title: e.actor.title ?? t.title },
      },
    };
  };

  // Any non-finishing event from a subagent (an old hub overwrites its spawn with thread-active heartbeats) creates or refreshes it.
  if (isSub && e.actor.subagent && e.verb !== "subagent-finished") {
    const name = e.actor.subagent;
    const key = subKey(name);
    const prev = st.subagents[key];
    const keep = prev && prev.finishedAt === undefined ? prev : undefined;
    const touched = fresh && target !== undefined && TRAIL_VERBS.has(e.verb);
    st = {
      ...st,
      subagents: {
        ...st.subagents,
        [key]: {
          key,
          name,
          wolf: wolfName,
          parentThreadId: threadId,
          workItem: (e.verb === "bound" && target?.kind === "work-item" ? target.id : undefined) ?? e.actor.workItem ?? keep?.workItem,
          ownThreadId: ownThreadId ?? keep?.ownThreadId,
          title: e.actor.title ?? keep?.title,
          workspace: e.workspace ?? keep?.workspace ?? thread0?.workspace,
          expiresAt: Math.max(keep?.expiresAt ?? 0, expiresAt),
          target: touched ? target : keep?.target,
          targetAt: touched ? now : keep?.targetAt,
        },
      },
    };
    if (e.verb === "thread-active" || e.verb === "thread-idle" || e.verb === "subagent-spawned") {
      st = { ...st, wolves: { ...st.wolves, [wolfName]: wolf } };
      return withWolfNeeds(st);
    }
  }

  switch (e.verb) {
    case "wolf-online":
      break; // the wolf is online (set above); nothing else to track
    case "wolf-offline":
      st = {
        ...st,
        wolves: { ...st.wolves, [wolfName]: { ...wolf, online: false, expiresAt: 0, activeThreadId: undefined, needsYou: false, needsYouThreadless: false } },
      };
      return withWolfNeeds(st);
    case "thread-active":
      if (tKey) {
        putThread({ ...mkThread(), active: true, idleAt: undefined, ...(e.workspace ? { workspace: e.workspace } : {}) });
        wolf = { ...wolf, activeThreadId: threadId };
      }
      break;
    case "thread-idle":
      if (tKey && thread0) {
        putThread({ ...thread0, active: false, idleAt: now });
        // An idle thread lives only for its fade (bound or waiting ones keep their event life).
        const cur = st.threads[tKey]!;
        const keep = cur.bound !== undefined || cur.needsYou;
        // A feature outlives its idle: it is dimmed on the map for FEATURE_IDLE_MS (a plain idle thread fades out in the fade window).
        const until = cur.feature !== undefined ? Math.max(cur.expiresAt, now + FEATURE_IDLE_MS) : keep ? cur.expiresAt : now + o.subagentFadeSec * 1000;
        st = { ...st, threads: { ...st.threads, [tKey]: { ...cur, expiresAt: until } } };
      }
      if (wolf.activeThreadId === threadId) wolf = { ...wolf, activeThreadId: undefined };
      break;
    case "bound":
      if (tKey && target && !isSub) putThread({ ...mkThread(), bound: target }); // a subagent's bind is its own touch, not its parent's
      if (target) wolf = { ...wolf, lastTarget: target };
      break;
    case "unbound":
      if (tKey && thread0 && !isSub) putThread({ ...thread0, bound: undefined });
      break;
    case "subagent-spawned": {
      const name = e.actor.subagent;
      if (!name) break;
      const key = subKey(name);
      st = {
        ...st,
        subagents: {
          ...st.subagents,
          [key]: {
            key,
            name,
            wolf: wolfName,
            parentThreadId: threadId,
            workItem: e.actor.workItem,
            ownThreadId,
            title: e.actor.title,
            workspace: e.workspace ?? thread0?.workspace,
            expiresAt,
          },
        },
      };
      break;
    }
    case "subagent-finished": {
      const name = e.actor.subagent;
      if (!name) break;
      const key = subKey(name);
      const prev = st.subagents[key] ?? { key, name, wolf: wolfName, parentThreadId: threadId, ownThreadId, title: e.actor.title, expiresAt };
      const fadeMs = o.subagentFadeSec * 1000;
      // A snapshot entry keeps its real remaining life: back-date finishedAt by the part of the fade already spent.
      const finishedAt = snapshotLife === undefined ? now : now - Math.max(0, fadeMs - snapshotLife);
      st = { ...st, subagents: { ...st.subagents, [key]: { ...prev, finishedAt, expiresAt: finishedAt + fadeMs } } };
      break;
    }
    case "needs-you":
      if (tKey) putThread({ ...mkThread(), needsYou: true });
      else wolf = { ...wolf, needsYouThreadless: true };
      wolf = { ...wolf, needsYou: true };
      break;
    case "answered":
      if (tKey && thread0) putThread({ ...thread0, needsYou: false });
      wolf = { ...wolf, needsYouThreadless: false }; // whether or not the thread is still in state
      break;
    default: // kb-read, kb-write, contribution, shipped
      if (target) wolf = { ...wolf, lastTarget: target };
  }
  st = { ...st, wolves: { ...st.wolves, [wolfName]: wolf } };
  if (fresh && target && TRAIL_VERBS.has(e.verb)) {
    // A work-touch lands on that work item only: a work item that is not on the map must not fall back to its domain node.
    // (The feed line names the item by title or id; it does not need the domain.)
    const target_: LiveTarget = WORK_VERBS.has(e.verb)
      ? { kind: target.kind, id: target.id, ...(target.title !== undefined ? { title: target.title } : {}) }
      : target;
    const origin =
      isSub && e.actor.subagent
        ? { subagentKey: subKey(e.actor.subagent) }
        : !isSub && tKey && (st.threads[tKey]?.feature ?? featureOfThread(threadId!)) !== undefined
          ? { featureKey: tKey }
          : {};
    const tr: LiveTrail = { id: e.id, wolf: wolfName, threadId, target: target_, verb: e.verb, at: now, ...origin };
    st = addTrail(st, tr, { id: e.id, wolf: wolfName, target: target_, verb: e.verb, at: now, ...origin }, o);
  }
  return withWolfNeeds(st);
}

function tick(s: LiveState, now: number, o: LiveOptions): LiveState {
  const wolves: Record<string, LiveWolf> = {};
  for (const [k, w] of Object.entries(s.wolves)) {
    const online = w.expiresAt > now;
    // An offline wolf stays, with no thread or alert state of its own.
    wolves[k] =
      online === w.online
        ? w
        : {
            ...w,
            online,
            activeThreadId: online ? w.activeThreadId : undefined,
            needsYou: online ? w.needsYou : false,
            needsYouThreadless: online ? w.needsYouThreadless : false,
          };
  }
  const subagents = Object.fromEntries(
    Object.entries(s.subagents).filter(([, a]) => (a.finishedAt === undefined ? a.expiresAt > now : now < a.finishedAt + o.subagentFadeSec * 1000)),
  );
  // A thread outlives its own expiry while one of its subagents is still in state (running or fading).
  const held = new Set(Object.values(subagents).map((a) => threadKey(a.wolf, a.parentThreadId ?? "")));
  const threads = Object.fromEntries(Object.entries(s.threads).filter(([k, t]) => t.expiresAt > now || held.has(k)));
  return withWolfNeeds({
    wolves,
    threads,
    subagents,
    trails: s.trails.filter((t) => now - t.at < o.trailSec * 1000),
    pulses: s.pulses.filter((p) => now - p.at < o.pulseMs),
    owner: s.owner && s.owner.expiresAt > now ? s.owner : null,
    now,
  });
}

/** What a viewer can see of a state; two states with the same signature draw the same. Shared by the store and the overlay. */
export function liveSignature(s: LiveState): string {
  const wolves = Object.values(s.wolves)
    .map((w) => `${w.name}${w.online ? 1 : 0}${w.needsYou ? 1 : 0}`)
    .join();
  return `${wolves}|${Object.keys(s.threads).length}|${Object.keys(s.subagents).length}|${s.trails.length}|${s.pulses.length}|${s.owner ? 1 : 0}`;
}

/** True while something in the state can still expire (so a clock is worth running). An offline roster alone is not. */
export function liveActive(s: LiveState): boolean {
  return (
    Object.values(s.wolves).some((w) => w.online) ||
    Object.keys(s.threads).length > 0 ||
    Object.keys(s.subagents).length > 0 ||
    s.trails.length > 0 ||
    s.pulses.length > 0 ||
    s.owner !== null
  );
}

/** The one reducer. Unknown verbs and malformed entries leave the state as it was. */
export function reduceLive(s: LiveState, a: LiveAction, o: LiveOptions = DEFAULT_LIVE_OPTIONS): LiveState {
  switch (a.type) {
    case "event":
      return applyEvent(s, a.event, a.now, o);
    case "tick":
      return tick(s, a.now, o);
    case "roster": {
      let wolves = s.wolves;
      for (const name of a.wolves) if (!wolves[name]) wolves = { ...wolves, [name]: wolfEntry(s, name) };
      return wolves === s.wolves ? s : { ...s, wolves };
    }
    case "threads": {
      // The roster is the truth for open feature threads: seed the missing, drop the seeded that left, and any that were archived.
      const open = new Map<string, RosterThread>();
      const closed = new Set<string>();
      for (const r of a.threads) {
        const k = threadKey(r.wolf, r.id);
        if (r.closed) closed.add(k);
        else if (featureOfThread(r.id, r.bound) !== undefined) open.set(k, r);
      }
      let threads = s.threads;
      let wolves = s.wolves;
      for (const [k, t] of Object.entries(s.threads)) {
        if ((t.seeded && !open.has(k)) || (closed.has(k) && !t.active)) {
          if (threads === s.threads) threads = { ...s.threads };
          delete threads[k];
        }
      }
      for (const [k, r] of open) {
        const cur = threads[k];
        if (cur?.seeded) {
          const opener = r.openerThreadId ? threadKey(r.wolf, r.openerThreadId) : undefined;
          if ((r.title !== undefined && r.title !== cur.title) || opener !== cur.opener)
            threads = { ...threads, [k]: { ...cur, ...(r.title !== undefined ? { title: r.title } : {}), opener } };
          continue;
        }
        const base: LiveThread = cur ?? {
          id: r.id,
          wolf: r.wolf,
          active: false,
          needsYou: false,
          idleAt: a.now,
          expiresAt: Infinity,
          feature: featureOfThread(r.id, r.bound),
          ...(r.bound ? { bound: r.bound as LiveTarget } : {}),
        };
        threads = {
          ...threads,
          [k]: {
            ...base,
            seeded: true,
            expiresAt: Infinity,
            title: cur?.title ?? r.title,
            opener: r.openerThreadId ? threadKey(r.wolf, r.openerThreadId) : undefined,
          },
        };
        if (!wolves[r.wolf]) wolves = { ...wolves, [r.wolf]: wolfEntry(s, r.wolf) }; // a hub hangs off its wolf's body (offline until presence says otherwise)
      }
      return threads === s.threads && wolves === s.wolves ? s : { ...s, threads, wolves };
    }
    case "resync": {
      // Frames may have been missed: forget everything event-derived (wolves stay, offline; roster-seeded features stay, idle) until a snapshot rebuilds it.
      const wolves = Object.fromEntries(
        Object.entries(s.wolves).map(([k, w]) => [
          k,
          { ...w, online: false, expiresAt: 0, needsYou: false, needsYouThreadless: false, activeThreadId: undefined },
        ]),
      );
      const threads = Object.fromEntries(
        Object.entries(s.threads)
          .filter(([, t]) => t.seeded)
          .map(([k, t]) => [
            k,
            {
              id: t.id,
              wolf: t.wolf,
              title: t.title,
              feature: t.feature,
              seeded: true as const,
              active: false,
              needsYou: false,
              idleAt: a.now,
              expiresAt: Infinity,
            },
          ]),
      );
      return { ...emptyLiveState(a.now), wolves, threads };
    }
    case "snapshot": {
      // Rebuild from the snapshot: threads, subagents, owner and wolf state come from it alone; known wolves stay on the roster.
      const base = reduceLive(s, { type: "resync", now: a.now }, o);
      let st = base;
      const snap = a.snapshot;
      for (const list of [snap.wolves, snap.threads, snap.subagents, snap.owner]) {
        for (const entry of list) {
          const life = entry.expiresAt - snap.at;
          if (life <= 0) continue;
          st = applyEvent(st, entry.event, a.now, o, life);
        }
      }
      return joinReports(st, a.reports);
    }
  }
}
