"use client";
// TODO(F17b markdown): a stand-in renderer. Blank-line paragraphs, fenced blocks in <pre>, inline code, links and full work ids; no headings, lists or tables.
// The props stay (`text`, `onLink`) so F17b's markdown renderer swaps in with one import. The link rules are ported from the old console's kb-markdown
// (class c: rules only; its markdown components are not brought along).
import { useMemo, useState, type ReactNode } from "react";
import { isFullWorkId } from "../../../shared/ui/work-id";
import { WorkIdChip } from "../../../shared/ui/work-id-chip";
import { UNRESOLVED_HREF, workIdFromHref } from "../model";

/** Above this many characters the body is cut and "Show raw" shows all of it as plain text. */
export const BODY_CAP = 50_000;

const INLINE = /`([^`\n]+)`|\[([^\]\n]*)\]\(([^)\s]*)\)|work-[a-z0-9][a-z0-9-]{0,38}-[0-9A-Za-z]{7}/g;

const RAW_BUTTON = "inline-flex min-h-11 min-w-11 items-center rounded-md border border-neutral-500/30 px-3 text-sm text-inherit hover:bg-neutral-500/10";

export interface KbMarkdownProps {
	text: string;
	/** What "Show raw" shows: the body as stored, before wikilinks were rewritten. Defaults to `text`. */
	raw?: string;
	/** An in-tab address that starts with "/" (not "//"): the page decides where it goes. */
	onLink?: (href: string) => void;
}

/** One link by kind: work id chip, unresolved wikilink (muted), #fragment in place, /path in-tab, schemeless relative as text, else a new tab. */
function Link({ href, label: escaped, onLink }: { href: string; label: string; onLink?: (href: string) => void }): ReactNode {
	// rewriteWikilinks escapes label characters for markdown; the page shows them as written.
	const label = escaped.replace(/\\([\\[\]*_`<!])/g, "$1");
	const workId = workIdFromHref(href);
	if (workId) return <WorkIdChip id={workId} />;
	if (href === UNRESOLVED_HREF) {
		return <span data-unresolved="true" title="No such entry" className="cursor-not-allowed text-neutral-500 underline decoration-dotted underline-offset-2">{label}</span>;
	}
	if (href.startsWith("#/")) return <a href={href} className="underline underline-offset-2">{label}</a>;
	if (href.startsWith("#")) {
		return (
			<a
				href={href}
				className="underline underline-offset-2"
				onClick={(e) => {
					// A bare #fragment must not reach the hash router: scroll to the heading instead.
					e.preventDefault();
					document.getElementById(href.slice(1))?.scrollIntoView?.();
				}}
			>
				{label}
			</a>
		);
	}
	if (href.startsWith("/") && !href.startsWith("//")) {
		return <a href={href} className="underline underline-offset-2" onClick={(e) => { e.preventDefault(); onLink?.(href); }}>{label}</a>;
	}
	// Only http, https and mailto leave the app as links; javascript:, data:, vbscript: and any other scheme stay plain text.
	if (!/^(https?|mailto):/i.test(href)) return <span>{label}</span>;
	return <a href={href} target="_blank" rel="noreferrer noopener" className="underline underline-offset-2">{label}</a>;
}

function inline(text: string, onLink?: (href: string) => void): ReactNode[] {
	const out: ReactNode[] = [];
	let last = 0;
	let n = 0;
	for (const m of text.matchAll(INLINE)) {
		if (m.index > last) out.push(text.slice(last, m.index));
		const key = n++;
		if (m[1] !== undefined) out.push(<code key={key} className="rounded bg-neutral-500/15 px-1 font-mono text-[0.9em]">{m[1]}</code>);
		else if (m[3] !== undefined) out.push(<Link key={key} href={m[3]} label={m[2] ?? ""} onLink={onLink} />);
		else if (isFullWorkId(m[0])) out.push(<WorkIdChip key={key} id={m[0]} />);
		else out.push(m[0]);
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push(text.slice(last));
	return out;
}

type Block = { kind: "p"; text: string } | { kind: "pre"; text: string };

/** Fences (``` or ~~~) become code blocks; the rest splits into paragraphs on blank lines. */
export function blocks(text: string): Block[] {
	const out: Block[] = [];
	let para: string[] = [];
	let code: string[] | null = null;
	let fence = "";
	const flush = (): void => {
		if (para.length > 0) out.push({ kind: "p", text: para.join("\n") });
		para = [];
	};
	for (const line of text.split("\n")) {
		if (code) {
			if (new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}[ \\t]*$`).test(line)) { out.push({ kind: "pre", text: code.join("\n") }); code = null; } else code.push(line);
			continue;
		}
		const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (open) { flush(); fence = open[1] ?? "```"; code = []; continue; }
		if (line.trim() === "") flush(); else para.push(line);
	}
	if (code) out.push({ kind: "pre", text: code.join("\n") });
	flush();
	return out;
}

export function KbMarkdown({ text, raw: rawText, onLink }: KbMarkdownProps): ReactNode {
	const [raw, setRaw] = useState(false);
	const big = text.length > BODY_CAP || (rawText ?? "").length > BODY_CAP;
	const shown = big ? text.slice(0, BODY_CAP) : text;
	// Memoised per body: a re-render (a chip card opening) does not parse a long entry again.
	const parts = useMemo(() => blocks(shown), [shown]);
	if (raw) {
		return (
			<div className="flex flex-col items-start gap-1">
				<pre className="whitespace-pre-wrap break-words font-mono text-xs">{rawText ?? text}</pre>
				<button type="button" onClick={() => setRaw(false)} className={RAW_BUTTON}>Show formatted</button>
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-3 text-sm leading-relaxed">
			{parts.map((b, i) => b.kind === "pre"
				? <pre key={i} className="overflow-x-auto rounded-md bg-neutral-500/10 p-3 font-mono text-xs">{b.text}</pre>
				: <p key={i} className="whitespace-pre-line break-words">{inline(b.text, onLink)}</p>)}
			{big ? (
				<div className="flex flex-col items-start gap-1 text-xs text-neutral-500">
					<p>This entry is long: showing the first {BODY_CAP.toLocaleString("en-US")} characters.</p>
					<button type="button" onClick={() => setRaw(true)} className={RAW_BUTTON}>Show raw</button>
				</div>
			) : null}
		</div>
	);
}
