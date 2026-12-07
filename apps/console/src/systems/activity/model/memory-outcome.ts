import type { HistoryRow } from "./history-state";

/** Shown on a promote row until the curator's curate-done for its topic is in the feed. */
export const WAITING_TEXT = "waiting for the curator";

/** What the curator did with a topic: the words before the entry, the entry it landed in (when filed) and the section. */
export interface Outcome { lead: string; entryId?: string; entryTitle?: string; section?: string; reason?: string; parts?: Outcome[] }

/** One curator decision from the hub's KB activity (GET /v1/kb/activity decisions.items), the fields the feed reads. */
export interface Decision { from: string; denTopicId: string; outcome: string; entryId?: string; title?: string; routing?: { subject?: { reason?: string } } }

/** A den topic id is a slug: "release-procedure-and-deploy" reads "Release procedure and deploy". */
export function topicTitle(slug: string): string {
	const s = slug.split("~")[0]!.replace(/[-_]+/g, " ").trim();
	return s ? s[0]!.toUpperCase() + s.slice(1) : slug;
}

/** Line 2 of a memory-promote row. `workTitle` is the resolved title of the work item a graduation or work-record promote belongs to. */
export function promoteLine(row: HistoryRow, workTitle: string | undefined): { text: string; title: string } {
	const d = row.data;
	if (d?.kind === "graduation" || d?.kind === "work") {
		const text = `${workTitle ?? d.workItem ?? "work item"} · ${d.kind === "graduation" ? "graduation" : "work record"}`;
		return { text, title: text };
	}
	const titles = (d?.topicIds ?? []).map(topicTitle);
	if (titles.length === 0) return { text: row.domain ?? "", title: row.domain ?? "" };
	return { text: titles.length === 1 ? titles[0]! : `${titles.length} topics`, title: titles.join(", ") };
}

/** The outcome a curate-done row records. */
export function outcomeOf(done: HistoryRow): Outcome {
	const d = done.data;
	const o = d?.outcome;
	const filed = done.target?.kind === "kb-entry" ? done.target.id : undefined;
	const section = d?.sectionTitle || d?.section || undefined;
	const lead = o === "merge" ? "merged into" : o === "create" ? "new entry" : (o ?? (filed ? "filed in" : "done"));
	return { lead, ...(filed && (o === "merge" || o === "create" || !o) ? { entryId: filed } : {}), ...(section && filed ? { section } : {}) };
}

const leadOf = (o: string, filed: boolean): string => (o === "merge" ? "merged into" : o === "create" ? "new entry" : (o || (filed ? "filed in" : "done")));

/** The outcome of one hub decision: its entry title and the router's one-sentence reason. */
export function outcomeOfDecision(d: Decision): Outcome {
	const filed = !!d.entryId && (d.outcome === "merge" || d.outcome === "create");
	const reason = d.routing?.subject?.reason;
	return { lead: leadOf(d.outcome, filed), ...(filed ? { entryId: d.entryId, ...(d.title ? { entryTitle: d.title } : {}) } : {}), ...(reason ? { reason } : {}) };
}

/** The outcome for a promote's first topic: the hub decisions of the same wolf for that topic or its split parts (`topic~suffix`), else the curate-done in the loaded feed (newest first); undefined while the curator has not answered. */
export function outcomeFor(promote: HistoryRow, rows: readonly HistoryRow[], decisions: readonly Decision[] = []): Outcome | undefined {
	const topic = promote.data?.topicIds?.[0];
	if (!topic) return undefined;
	const wolf = promote.actor?.wolf;
	const hits = decisions.filter((d) => (!wolf || d.from === wolf) && (d.denTopicId === topic || d.denTopicId.startsWith(`${topic}~`)));
	if (hits.length === 1) return outcomeOfDecision(hits[0]!);
	if (hits.length > 1) return { lead: `split in ${hits.length}:`, parts: hits.map(outcomeOfDecision) };
	const done = rows.find((r) => r.verb === "curate-done" && r.data?.ref === topic);
	return done ? outcomeOf(done) : undefined;
}

/** Plain text of an outcome; `entryTitle` falls back to the entry id. */
export function outcomeText(o: Outcome, entryTitle: string | undefined): string {
	if (o.parts) return `${o.lead} ${o.parts.map((p) => outcomeText(p, p.entryTitle)).join(" · ")}`;
	const entry = o.entryId ? ` ${o.entryTitle ?? entryTitle ?? o.entryId}` : "";
	return `${o.lead}${entry}${o.section ? ` · ${o.section}` : ""}`;
}
