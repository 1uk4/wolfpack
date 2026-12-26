// KB replayer (pure): the newest KB change batches grouped into batches, opacity by age, and a batch's paths as graph node ids.
import type { KbActivityChange } from "@wolfpack/protocol";

/** The domain read first: its answer says whether the hub is non-blocking (`source.activityAsync`) and lists every domain. */
export const REPLAY_DOMAINS: readonly string[] = ["wolfpack"];

/** The domains the replayer reads: every domain on the map when the hub's first answer has `source.activityAsync === true`, otherwise wolfpack only (an older hub stalls on a wider read). */
export function replayDomains(first: { source: { activityAsync?: boolean }; domains?: ReadonlyArray<{ domain: string }> } | undefined): string[] {
  const base = [...REPLAY_DOMAINS];
  if (first?.source.activityAsync !== true) return base;
  return [...new Set([...base, ...(first.domains ?? []).map((d) => d.domain)])];
}

/** A domain read as the query cache reports it (undefined: never started). */
export interface ReadState {
  status: string;
  fetchStatus: string;
}

/** Sequential gating: read i may run only when read i-1 has settled (has an answer or an error, and nothing in flight). Read 0 always may. */
export function sequentialEnabled(states: ReadonlyArray<ReadState | undefined>): boolean[] {
  return states.map((_, i) => {
    if (i === 0) return true;
    const prev = states[i - 1];
    return prev !== undefined && prev.status !== "pending" && prev.fetchStatus === "idle";
  });
}

/** The replayer lists this many newest batches, whatever their age. */
export const MAX_BATCHES = 10;

export type Change = Pick<KbActivityChange, "at" | "entryId" | "action" | "title" | "domain" | "path" | "runId" | "from" | "denTopicId">;

export interface Batch {
  /** runId, or `solo:<domain>:<entryId>@<at>` of the oldest change. */
  id: string;
  /** Newest change time (ms). */
  at: number;
  kind: string;
  counts: Record<string, number>;
  domains: string[];
  changes: Change[];
}

/** Batch kind from the change origin: `from` names the source (sweep wolves, graduation, ...); retire/other actions fall back to the action. */
export function batchKind(changes: readonly Change[]): string {
  const first = changes[0]!;
  if (changes.every((c) => c.action === "retire")) return "retire";
  const f = (first.from ?? "").toLowerCase();
  if (f.includes("graduat")) return "graduation";
  if (f.includes("promote")) return "promote";
  if (f.includes("split")) return "split";
  if (f.includes("history")) return "history";
  if (!first.runId) return changes.length === 1 ? first.action : "batch";
  return "sweep";
}

/** Entries less than this apart (any domain) chain into one batch. */
export const BATCH_GAP_MS = 10 * 60_000;
/** Play: one entry fires this long after the previous one in a batch. */
export const FIRE_GAP_MS = 1000;
/** Replay's own (shorter) timings for live's KB write animation, in ms: dot trip, nerve run, lit path (it lasts about 3 entries at FIRE_GAP_MS: nerve + glow = 3000); the lit path eases out over `fade`. `pulse` is the ring at the entry: it plays when the nerve head arrives (start of the lit path) and ends before the path fades, so it adds nothing to a fire's length. */
export const REPLAY_TIMING = { travel: 1000, nerve: 800, glow: 2200, pulse: 600, fade: 600 } as const;
/** How faint the wolves are drawn during a replay with Live off. */
export const REPLAY_WOLF_ALPHA = 0.4;
/** A replay fire is live's KB write animation: the dot's trip to the domain node, the nerve run, the lit path (the arrival ring plays inside it). Its length is the sum, and the last fire of a play is awaited this long. */
export const FIRE_MS = REPLAY_TIMING.travel + REPLAY_TIMING.nerve + REPLAY_TIMING.glow;

/** Domain of an entry id `kb-<domain>-<id>` (the first segment; a hyphenated domain needs the graph, see enrichChanges). */
export function domainOfEntryId(entryId: string): string | undefined {
  return /^kb-([^-]+)-/.exec(entryId)?.[1];
}

/** Groups changes up to `now` (no age limit): sorted by time, consecutive changes under 10 minutes apart (any domain) chain into one batch, no span cap; a runId's changes never split (batches sharing a runId merge). Batch id: the runId when exactly one, else derived from the oldest change. Newest batch first, changes inside newest first. */
export function groupBatches(changes: readonly Change[], now: number): Batch[] {
  const items = changes
    .map((c) => ({ c, t: Date.parse(c.at) }))
    .filter((x) => Number.isFinite(x.t) && x.t <= now)
    .sort((x, y) => x.t - y.t);
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const union = (x: number, y: number): void => {
    parent[find(x)] = find(y);
  };
  const byRun = new Map<string, number>();
  items.forEach((x, i) => {
    if (i > 0 && x.t - items[i - 1]!.t < BATCH_GAP_MS) union(i - 1, i);
    if (x.c.runId) {
      const j = byRun.get(x.c.runId);
      if (j === undefined) byRun.set(x.c.runId, i);
      else union(j, i);
    }
  });
  const groups = new Map<number, Change[]>();
  items.forEach((x, i) => {
    const r = find(i);
    let l = groups.get(r);
    if (!l) groups.set(r, (l = []));
    l.push(x.c);
  });
  const out: Batch[] = [];
  for (const asc of groups.values()) {
    const list = [...asc].reverse();
    const counts: Record<string, number> = {};
    for (const c of list) counts[c.action] = (counts[c.action] ?? 0) + 1;
    const domains = [
      ...new Set(
        list.flatMap((c) => {
          const d = c.domain ?? domainOfEntryId(c.entryId);
          return d ? [d] : [];
        }),
      ),
    ].sort();
    const runs = new Set(list.flatMap((c) => (c.runId ? [c.runId] : [])));
    const first = asc[0]!;
    const id = runs.size === 1 ? [...runs][0]! : `solo:${first.domain ?? domainOfEntryId(first.entryId) ?? ""}:${first.entryId}@${first.at}`;
    out.push({ id, at: Date.parse(list[0]!.at), kind: batchKind(list), counts, domains, changes: list });
  }
  return out.sort((x, y) => y.at - x.at);
}

interface MapNode {
  id: string;
  kind: string;
  label: string;
  depth: number;
  domain?: string;
}
interface MapEdge {
  source: string;
  target: string;
  kind: string;
}

/** Fills a missing `domain` (graph entry node, else the entry id) and a missing `path` (domain, then sections top-down) from the KB map; a change the map lacks keeps what it has. Pure. */
export function enrichChanges<C extends Change>(changes: readonly C[], nodes: readonly MapNode[], edges: readonly MapEdge[]): C[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parent = new Map<string, string>();
  for (const e of edges) {
    if (e.kind !== "hierarchy") continue;
    const s = byId.get(e.source),
      t = byId.get(e.target);
    if (!s || !t) continue;
    const [p, c] = s.depth <= t.depth ? [s, t] : [t, s];
    if (c.kind === "entry" || c.kind === "section") parent.set(c.id, p.id);
  }
  return changes.map((c) => {
    const ent = byId.get(`ent:${c.entryId}`);
    const domain = c.domain ?? ent?.domain ?? domainOfEntryId(c.entryId);
    if (c.path && c.path.length > 0) return domain && !c.domain ? { ...c, domain } : c;
    const chain: Array<{ id: string; title: string }> = [];
    if (ent) {
      for (let cur = parent.get(ent.id), n = 0; cur && n < 12; cur = parent.get(cur), n++) {
        const node = byId.get(cur)!;
        if (node.kind === "section") chain.unshift({ id: cur.slice(4), title: node.label });
        else if (node.kind === "domain") {
          chain.unshift({ id: cur.slice(4), title: node.label });
          break;
        }
      }
    }
    if (chain.length === 0 || chain[0]!.id !== domain) {
      if (domain) chain.unshift({ id: domain, title: domain });
    }
    return { ...c, ...(domain ? { domain } : {}), ...(chain.length ? { path: chain } : {}) };
  });
}

/** Graph node ids a change lights: its domain, each section on its path and the entry. Path ids: first is the domain, the rest section ids. */
export function nodeIdsOf(c: Pick<Change, "entryId" | "domain" | "path">): string[] {
  const ids: string[] = [];
  const path = c.path ?? [];
  const dom = c.domain ?? path[0]?.id;
  if (dom) ids.push(`dom:${dom}`);
  for (const p of path.slice(1)) ids.push(`sec:${p.id}`);
  ids.push(`ent:${c.entryId}`);
  return ids;
}

/** A batch's play order: every entry, oldest first (a batch's changes are stored newest first). */
export function fireOrder(b: Pick<Batch, "changes">): Change[] {
  return [...b.changes].reverse();
}

/** The wolves a batch's changes name (`from`), in first-seen order, kept to the pack's known wolves: the ones replay draws dimly when Live is off. */
export function replayWolfNames(changes: ReadonlyArray<Pick<Change, "from">>, known: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const c of changes) if (c.from && known.has(c.from) && !out.includes(c.from)) out.push(c.from);
  return out;
}

/** The newest `MAX_BATCHES` batches of `changes` (any age). `truncated`: a domain's read came back full, so its oldest batch may be cut; that batch is dropped unless 10 newer ones exist. */
export function lastBatches(changes: readonly Change[], now: number, truncated = false): Batch[] {
  const all = groupBatches(changes, now);
  return (truncated ? all.slice(0, -1) : all).slice(0, MAX_BATCHES);
}

/** Header count copy: "Last 10 batches · 8 changes", "Last batch · 2 changes". Undefined for no batches. */
export function batchesHeader(batches: readonly Batch[]): string | undefined {
  if (batches.length === 0) return undefined;
  const n = batches.reduce((a, b) => a + b.changes.length, 0);
  const head = batches.length === 1 ? "Last batch" : `Last ${batches.length} batches`;
  return `${head} · ${n} ${n === 1 ? "change" : "changes"}`;
}

/** A batch's time label: time only for today, weekday and time within the last 7 days, otherwise day, month and time. Calendar days in local time. */
export function batchTimeLabel(ts: number, now: number, locale?: string): string {
  const d = new Date(ts);
  const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(new Date(now)) - dayStart(d)) / 86_400_000);
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(d);
  if (days <= 0) return time;
  if (days < 7) return `${new Intl.DateTimeFormat(locale, { weekday: "short" }).format(d)} ${time}`;
  const day = new Intl.DateTimeFormat(locale, { day: "numeric" }).format(d);
  const month = new Intl.DateTimeFormat(locale, { month: "short" }).format(d);
  return `${day} ${month}, ${time}`;
}
