// KB replayer (pure): the last 24h of KB changes grouped into batches, opacity by age, and a batch's paths as graph node ids.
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
export interface ReadState { status: string; fetchStatus: string }

/** Sequential gating: read i may run only when read i-1 has settled (has an answer or an error, and nothing in flight). Read 0 always may. */
export function sequentialEnabled(states: ReadonlyArray<ReadState | undefined>): boolean[] {
	return states.map((_, i) => {
		if (i === 0) return true;
		const prev = states[i - 1];
		return prev !== undefined && prev.status !== "pending" && prev.fetchStatus === "idle";
	});
}

export const WINDOW_MS = 24 * 3_600_000;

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
/** Hover/select fires at most this many entries (oldest first) so a huge batch queues few timers. */
export const MAX_HOVER_FIRES = 20;
/** Play: one entry fires this long after the previous one in a batch. */
export const FIRE_GAP_MS = 1000;
/** A fire's short rise to full brightness. */
export const FIRE_RISE_MS = 250;
/** A fire fades out linearly over the next 3 entries (3 gaps after its rise); the last fire of a play is awaited this long. */
export const FIRE_MS = 3 * FIRE_GAP_MS + FIRE_RISE_MS;
/** Play: pause after a batch's last fire before the next batch starts (dead time is skipped). */
export const BATCH_PAUSE_MS = 2000;

/** Domain of an entry id `kb-<domain>-<id>` (the first segment; a hyphenated domain needs the graph, see enrichChanges). */
export function domainOfEntryId(entryId: string): string | undefined {
	return /^kb-([^-]+)-/.exec(entryId)?.[1];
}

/** Groups changes within [now-24h, now]: sorted by time, consecutive changes under 10 minutes apart (any domain) chain into one batch, no span cap; a runId's changes never split (batches sharing a runId merge). Batch id: the runId when exactly one, else derived from the oldest change. Newest batch first, changes inside newest first. */
export function groupBatches(changes: readonly Change[], now: number): Batch[] {
	const items = changes
		.map((c) => ({ c, t: Date.parse(c.at) }))
		.filter((x) => Number.isFinite(x.t) && x.t <= now && now - x.t <= WINDOW_MS)
		.sort((x, y) => x.t - y.t);
	const parent = items.map((_, i) => i);
	const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
	const union = (x: number, y: number): void => { parent[find(x)] = find(y); };
	const byRun = new Map<string, number>();
	items.forEach((x, i) => {
		if (i > 0 && x.t - items[i - 1]!.t < BATCH_GAP_MS) union(i - 1, i);
		if (x.c.runId) { const j = byRun.get(x.c.runId); if (j === undefined) byRun.set(x.c.runId, i); else union(j, i); }
	});
	const groups = new Map<number, Change[]>();
	items.forEach((x, i) => { const r = find(i); let l = groups.get(r); if (!l) groups.set(r, (l = [])); l.push(x.c); });
	const out: Batch[] = [];
	for (const asc of groups.values()) {
		const list = [...asc].reverse();
		const counts: Record<string, number> = {};
		for (const c of list) counts[c.action] = (counts[c.action] ?? 0) + 1;
		const domains = [...new Set(list.flatMap((c) => { const d = c.domain ?? domainOfEntryId(c.entryId); return d ? [d] : []; }))].sort();
		const runs = new Set(list.flatMap((c) => (c.runId ? [c.runId] : [])));
		const first = asc[0]!;
		const id = runs.size === 1 ? [...runs][0]! : `solo:${first.domain ?? domainOfEntryId(first.entryId) ?? ""}:${first.entryId}@${first.at}`;
		out.push({ id, at: Date.parse(list[0]!.at), kind: batchKind(list), counts, domains, changes: list });
	}
	return out.sort((x, y) => y.at - x.at);
}

interface MapNode { id: string; kind: string; label: string; depth: number; domain?: string }
interface MapEdge { source: string; target: string; kind: string }

/** Fills a missing `domain` (graph entry node, else the entry id) and a missing `path` (domain, then sections top-down) from the KB map; a change the map lacks keeps what it has. Pure. */
export function enrichChanges<C extends Change>(changes: readonly C[], nodes: readonly MapNode[], edges: readonly MapEdge[]): C[] {
	const byId = new Map(nodes.map((n) => [n.id, n]));
	const parent = new Map<string, string>();
	for (const e of edges) {
		if (e.kind !== "hierarchy") continue;
		const s = byId.get(e.source), t = byId.get(e.target);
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
				else if (node.kind === "domain") { chain.unshift({ id: cur.slice(4), title: node.label }); break; }
			}
		}
		if (chain.length === 0 || chain[0]!.id !== domain) { if (domain) chain.unshift({ id: domain, title: domain }); }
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

export interface Fire { /** Offset from the start of the play (ms). */ atMs: number; batchId: string; change: Change }

/** The play script: batches oldest to newest, entries oldest first, one every FIRE_GAP_MS; the next batch starts BATCH_PAUSE_MS after the last fire of the one before (dead time skipped). */
export function replaySchedule(batches: readonly Batch[]): Fire[] {
	const out: Fire[] = [];
	let t = 0;
	for (const b of [...batches].sort((x, y) => x.at - y.at)) {
		const asc = [...b.changes].reverse();
		asc.forEach((change, i) => out.push({ atMs: t + i * FIRE_GAP_MS, batchId: b.id, change }));
		t += (asc.length - 1) * FIRE_GAP_MS + BATCH_PAUSE_MS;
	}
	return out;
}

/** Play position (ms into the schedule) of a batch's first fire; 0 when the batch is not in the schedule. */
export function batchOffset(schedule: readonly Fire[], batchId: string): number {
	return schedule.find((f) => f.batchId === batchId)?.atMs ?? 0;
}
