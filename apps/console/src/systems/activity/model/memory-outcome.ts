import type { HistoryRow } from "./history-state";

/** Shown on a promote row until the curator's curate-done for its topic is in the feed. */
export const WAITING_TEXT = "waiting for the curator";

/** What the curator did with a topic: the words before the entry, the entry it landed in (when filed) and the section. */
export interface Outcome { lead: string; entryId?: string; section?: string }

/** A den topic id is a slug: "release-procedure-and-deploy" reads "Release procedure and deploy". */
export function topicTitle(slug: string): string {
	const s = slug.replace(/[-_]+/g, " ").trim();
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

/** The curate-done in the loaded feed (newest first) for this promote's first topic, as an outcome; undefined while the curator has not answered. */
export function outcomeFor(promote: HistoryRow, rows: readonly HistoryRow[]): Outcome | undefined {
	const topic = promote.data?.topicIds?.[0];
	if (!topic) return undefined;
	const done = rows.find((r) => r.verb === "curate-done" && r.data?.ref === topic);
	return done ? outcomeOf(done) : undefined;
}

/** Plain text of an outcome; `entryTitle` falls back to the entry id. */
export function outcomeText(o: Outcome, entryTitle: string | undefined): string {
	const entry = o.entryId ? ` ${entryTitle ?? o.entryId}` : "";
	return `${o.lead}${entry}${o.section ? ` · ${o.section}` : ""}`;
}
