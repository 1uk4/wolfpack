// The Knowledge system's pure helpers. Ported from the old console's core/kb/kb.ts (entry address, relative time) with the memory-event parts left out;
// `workIdFromHref` and `kbRefs` are new. Browser-safe: no IO.
import { parseLedgerTime } from "@wolfpack/protocol/ledger-time";
import { hashRoute } from "../../../shared/manifest";
import { isFullWorkId } from "../../../shared/ui/work-id";
import type { Answer, Api } from "../../../shared/sdk";

export type KbEntryDetail = Answer<Api["kb"]["getEntry"]>;

/** The address of one entry: `#/kb/entry?id=<id>`. */
export const entryHref = (id: string): string => hashRoute("/kb/entry", { id });

/** A work id behind a markdown link: the bare full id, or a link whose href is that id (the body renderer links ids that way). */
export function workIdFromHref(href: string | undefined): string | null {
	if (!href) return null;
	return isFullWorkId(href) ? href : null;
}

/** Entry references `kb-<domain>-<id>` found in a text, in order of first appearance, without repeats. */
export function kbRefs(text: string): string[] {
	const out: string[] = [];
	for (const m of text.matchAll(/\bkb-[a-z0-9][a-z0-9-]{0,38}-[0-9A-Za-z]{7}\b/g)) if (!out.includes(m[0])) out.push(m[0]);
	return out;
}

/** "3m ago" / "just now" for a ledger timestamp; `now` injectable for tests. */
export function kbRelativeTime(iso: string, now: number = Date.now()): string {
	const t = parseLedgerTime(iso);
	if (Number.isNaN(t)) return iso;
	const s = Math.floor(Math.max(0, now - t) / 1000);
	if (s < 10) return "just now";
	if (s < 60) return `${s}s ago`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.floor(m / 60);
	if (h < 48) return `${h}h ago`;
	return `${Math.floor(h / 24)}d ago`;
}
