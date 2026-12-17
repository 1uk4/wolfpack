"use client";
import { ArrowLeft, Combine, FilePlus2, FileX, Search } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { loadOf } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { hashRoute, type PanelViewProps } from "../../../shared/manifest";
import { useHasPaneHeader, usePaneHeader } from "../../../shared/panes/pane-header";
import { goTo, openPane, useHashQuery } from "../../../shared/shell/route-seam";
import { Button, Chip, Filters, List, PageHeader, Row, StateBlock } from "../../../shared/ui/page";
import { useKbCommits, useKbDomains, useKbSearch, useReadingLocalCopy } from "../hooks";
import { changeKind, entryHref, kbRelativeTime, type ChangeKind } from "../model";
import { LocalCopyBanner } from "./banner";
import { EntryView } from "./entry";
import { UsageSection } from "./usage";

const READ_ONLY = "Read-only. Entries are written by the wolves.";
const FIELD = "min-h-11 min-w-0 rounded-md border border-neutral-500/30 bg-transparent px-2 text-sm";

/** `#/kb` the index (`&domain=<id>`), `#/kb/entry?id=<id>` one entry. Two routes, two components; the manifest points each at its own. */
export function KnowledgePage(): ReactNode {
	const domain = useHashQuery().get("domain");
	const local = useReadingLocalCopy();
	const domains = useKbDomains();
	const field = useRef<HTMLInputElement>(null);
	const [submitted, setSubmitted] = useState("");
	// In a pane the header already says "Knowledge"; the read-only line rides in its status slot, and the view draws no title of its own.
	const inPane = useHasPaneHeader();
	usePaneHeader(inPane ? { status: <span className="text-xs text-muted-foreground">{READ_ONLY}</span> } : {});
	return (
		<section className="flex flex-col pb-6">
			{inPane ? null : <PageHeader title="Knowledge" note={READ_ONLY} />}
			{local ? <LocalCopyBanner /> : null}
			<form className="flex items-center gap-2 px-4 pt-3" role="search" onSubmit={(e) => { e.preventDefault(); setSubmitted(field.current?.value.trim() ?? ""); }}>
				<input ref={field} aria-label="Search the knowledge base" placeholder="Search" className={`${FIELD} flex-1`} />
				<Button type="submit"><Search aria-hidden="true" className="size-4" />Search</Button>
			</form>
			<Filters active={domain ? 1 : 0}>
				<select
					aria-label="Domain"
					className={FIELD}
					value={domain ?? ""}
					onChange={(e) => goTo(e.target.value ? hashRoute("/kb", { domain: e.target.value }) : hashRoute("/kb"))}
				>
					<option value="">All domains</option>
					{(domains.data ?? []).map((d) => <option key={d.id} value={d.id}>{d.name ?? d.id}</option>)}
				</select>
			</Filters>
			{submitted ? <Hits query={submitted} domain={domain} /> : <Commits domain={domain} />}
			{local ? null : (domain ? [domain] : (domains.data ?? []).map((d) => d.id)).map((d) => <UsageSection key={d} domain={d} />)}
		</section>
	);
}

function Hits({ query, domain }: { query: string; domain: string | null }): ReactNode {
	const q = useKbSearch(query, domain);
	return (
		<QueryView load={loadOf(q)} loadingText="Searching…" onRetry={q.refresh}>
			{(hits) => hits.length === 0 ? <StateBlock kind="empty" text={`Nothing found for "${query}".`} /> : (
				<List label="Search results">
					{hits.map((h) => (
						<Row key={h.id} title={<a href={entryHref(h.id)} className="inline-flex min-h-11 items-center underline">{h.title}</a>} detail={h.summary} status={<Chip>{h.workspace}</Chip>} />
					))}
				</List>
			)}
		</QueryView>
	);
}

const KIND_ICONS = { new: FilePlus2, removed: FileX, merged: Combine } as const;

function KindIcon({ kind, label }: ChangeKind): ReactNode {
	const Icon = KIND_ICONS[kind];
	return <span role="img" aria-label={label} title={label} className="flex shrink-0 items-center"><Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" /></span>;
}

function Commits({ domain }: { domain: string | null }): ReactNode {
	const q = useKbCommits(domain);
	return (
		<>
			<h2 className="px-4 pt-4 text-sm font-medium">Recent changes</h2>
			<QueryView load={loadOf(q)} loadingText="Loading changes…" onRetry={q.refresh}>
				{(commits) => commits.length === 0 ? <StateBlock kind="empty" text="No changes yet." /> : (
					<List label="Recent changes">
						{commits.map((c) => (
							<Row key={c.commit} leading={<KindIcon {...changeKind(c.files)} />} title={c.message} detail={`${kbRelativeTime(c.at)} · ${c.files.length} ${c.files.length === 1 ? "file" : "files"}${c.actor ? ` · ${c.actor}` : ""}`} status={<Chip>{c.domain}</Chip>} />
						))}
					</List>
				)}
			</QueryView>
		</>
	);
}

/** The Knowledge tab of the docked panel: search and recent changes, or the selected entry (`focusNode` is `ent:<id>`) with a back button. No page header. */
export function KnowledgePanel({ focusNode, onFocusNode }: PanelViewProps): ReactNode {
	const domain = useHashQuery().get("domain");
	const field = useRef<HTMLInputElement>(null);
	const [submitted, setSubmitted] = useState("");
	const entry = focusNode?.startsWith("ent:") ? decodeURIComponent(focusNode.slice(4)) : null;
	// An entry link inside the list opens in a pane beside the page; the drawer stays.
	const open = (e: React.MouseEvent): void => {
		const a = (e.target as Element).closest?.("a");
		const m = /^#\/kb\/entry\?id=([^&]+)/.exec(a?.getAttribute("href") ?? "");
		if (!m || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
		e.preventDefault();
		openPane(`/kb/entry?id=${m[1]}`);
	};
	if (entry) {
		return (
			<div className="flex flex-col gap-2">
				<Button type="button" onClick={() => onFocusNode?.("")}><ArrowLeft aria-hidden="true" className="size-4" />Back to the list</Button>
				<EntryView id={entry} embedded onOpen={(d) => onFocusNode?.(`ent:${d.id}`)} />
			</div>
		);
	}
	return (
		<div className="-mx-4 flex flex-col pb-6" onClick={open} role="presentation">
			<form className="flex items-center gap-2 px-4 pt-3" role="search" onSubmit={(e) => { e.preventDefault(); setSubmitted(field.current?.value.trim() ?? ""); }}>
				<input ref={field} aria-label="Search the knowledge base" placeholder="Search" className={`${FIELD} flex-1`} />
				<Button type="submit"><Search aria-hidden="true" className="size-4" />Search</Button>
			</form>
			{submitted ? <Hits query={submitted} domain={domain} /> : <Commits domain={domain} />}
		</div>
	);
}

/** `#/kb/entry?id=<id>[&h=<heading slug>]`; without an id there is nothing to show, so it falls back to the index. */
export function EntryPage(): ReactNode {
	const query = useHashQuery();
	const id = query.get("id");
	if (!id) return <KnowledgePage />;
	return <EntryView id={id} heading={query.get("h")} />;
}
