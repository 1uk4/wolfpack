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
/** Opacity of a batch exactly 24h old: above the canvas SEARCH_DIM (0.2) by a visible margin, so a lit batch never draws dimmer than unlit nodes. */
export const MIN_OPACITY = 0.35;

export type Change = Pick<KbActivityChange, "at" | "entryId" | "action" | "title" | "domain" | "path" | "runId" | "from" | "denTopicId">;

export interface Batch {
	/** runId, or `solo:<entryId>@<at>` for a change with no runId. */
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

/** Gap under which changes without a runId in one domain count as one batch. */
export const SOLO_GAP_MS = 3 * 60_000;
/** Longest span of a runId-less batch (first to last change): a steady stream does not merge into one batch. */
export const SOLO_SPAN_MS = 15 * 60_000;

/** Domain of an entry id `kb-<domain>-<id>` (the first segment; a hyphenated domain needs the graph, see enrichChanges). */
export function domainOfEntryId(entryId: string): string | undefined {
	return /^kb-([^-]+)-/.exec(entryId)?.[1];
}

/** Groups changes within [now-24h, now]: by runId (always wins); the rest chain per domain while consecutive changes are under 3 minutes apart and the batch spans under 15 minutes (else a new batch starts). Newest batch first, changes inside newest first. */
export function groupBatches(changes: readonly Change[], now: number): Batch[] {
	const map = new Map<string, Change[]>();
	const loose: Change[] = [];
	for (const c of changes) {
		const t = Date.parse(c.at);
		if (!Number.isFinite(t) || t > now || now - t > WINDOW_MS) continue;
		if (!c.runId) { loose.push(c); continue; }
		let list = map.get(c.runId);
		if (!list) map.set(c.runId, (list = []));
		list.push(c);
	}
	const byDom = new Map<string, Change[]>();
	for (const c of loose) {
		const d = c.domain ?? domainOfEntryId(c.entryId) ?? "";
		let l = byDom.get(d);
		if (!l) byDom.set(d, (l = []));
		l.push(c);
	}
	for (const [d, list] of byDom) {
		list.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
		let cur: Change[] = [];
		const flush = (): void => { if (cur.length) map.set(`solo:${d}:${cur[0]!.entryId}@${cur[0]!.at}`, cur); cur = []; };
		for (const c of list) {
			if (cur.length && (Date.parse(c.at) - Date.parse(cur[cur.length - 1]!.at) >= SOLO_GAP_MS || Date.parse(c.at) - Date.parse(cur[0]!.at) >= SOLO_SPAN_MS)) flush();
			cur.push(c);
		}
		flush();
	}
	const out: Batch[] = [];
	for (const [id, list] of map) {
		list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
		const counts: Record<string, number> = {};
		for (const c of list) counts[c.action] = (counts[c.action] ?? 0) + 1;
		const domains = [...new Set(list.flatMap((c) => { const d = c.domain ?? domainOfEntryId(c.entryId); return d ? [d] : []; }))].sort();
		out.push({ id, at: Date.parse(list[0]!.at), kind: batchKind(list), counts, domains, changes: list });
	}
	return out.sort((a, b) => b.at - a.at);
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

/** 1 at age 0, falling linearly to MIN_OPACITY at 24h, in steps of 0.05 (so the canvas only rebuilds geometry on a visible change). */
export function opacityByAge(ageMs: number): number {
	const a = Math.min(Math.max(ageMs, 0), WINDOW_MS) / WINDOW_MS;
	return Math.max(MIN_OPACITY, Math.round((1 - a * (1 - MIN_OPACITY)) * 20) / 20);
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

export interface HighlightSetOut { ids: Set<string>; opacity: number }

/** One set per batch at or before `playhead` (ms): opacity by the batch's age at the playhead; batches older than 24h before it are dropped. */
export function setsAt(batches: readonly Batch[], playhead: number): HighlightSetOut[] {
	const out: HighlightSetOut[] = [];
	for (const b of batches) {
		const age = playhead - b.at;
		if (age < 0 || age > WINDOW_MS) continue;
		out.push({ ids: new Set(b.changes.flatMap(nodeIdsOf)), opacity: opacityByAge(age) });
	}
	return out;
}

/** A single batch at full opacity (hover / selection). */
export function setOfBatch(b: Batch): HighlightSetOut[] {
	return [{ ids: new Set(b.changes.flatMap(nodeIdsOf)), opacity: 1 }];
}
