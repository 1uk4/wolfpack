"use client";
// A workspace's Instructions (decision 0119): the instructions document and its standards, edited as plain markdown. Reads are open to every paired
// device; writes are owner only, so a 403 turns the panel read-only. A save sends the revision it read; a 409 shows what the hub holds now.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRuntime, useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { useDeleteDoc, useDocRevisions, useInstructions, usePutDoc, useSetInstructionsSource } from "../hooks";
import { byteCounter, standardNameError } from "../model/instructions";
import { Notice } from "./notice";

type Meta = { name: string; revision: number; updatedAt: string; updatedBy: string; deleted: boolean; bytes: number; text?: string };
const field = "min-h-11 rounded-md border border-border bg-transparent px-2";

export function InstructionsPanel({ workspace }: { workspace: string }): ReactNode {
	const q = useInstructions(workspace);
	return (
		<section aria-label={`Instructions of ${workspace}`} className="border-t border-neutral-500/15 bg-neutral-500/5 pb-3">
			<QueryView load={loadOf(q)} loadingText="Loading instructions…" onRetry={q.refresh}>
				{(d) => <PanelBody workspace={workspace} instructions={d.manifest.instructions} standards={d.manifest.standards} source={d.source} />}
			</QueryView>
		</section>
	);
}

function PanelBody({ workspace, instructions, standards, source }: { workspace: string; instructions: Meta | null; standards: Meta[]; source: "hub" | "repo" | null }): ReactNode {
	const writes = useWritesEnabled();
	const [forbidden, setForbidden] = useState(false);
	const [open, setOpen] = useState<string>("instructions");
	const setSource = useNoticed(useSetInstructionsSource());
	const del = useNoticed(useDeleteDoc());
	const live = standards.filter((s) => !s.deleted);
	const canWrite = writes && !forbidden;
	const metaOf = (name: string): Meta | null => (name === "instructions" ? instructions : standards.find((s) => s.name === name) ?? null);
	const current = metaOf(open);
	// A standard another device deleted: fall back to the main document.
	useEffect(() => { if (open !== "instructions" && (!current || current.deleted)) setOpen("instructions"); }, [open, current]);
	return (
		<>
			<div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm">
				<span className="text-muted-foreground">Rules come from</span>
				{(["hub", "repo"] as const).map((s) => (
					<Button key={s} disabled={!canWrite || setSource.busy || source === s} label={`Use ${s}`} onClick={() => void setSource.run({ workspace, source: s }, `Rules now come from the ${s}.`)}>
						{s === "hub" ? "Hub" : "Repo"}{source === s ? " ✓" : ""}
					</Button>
				))}
			</div>
			<Notice notice={setSource.notice ?? del.notice} />
			{forbidden ? <p className="px-4 pt-2 text-xs text-muted-foreground">Only the owner can change instructions. You can read them here.</p> : null}
			<List label="Documents">
				<DocRow doc={instructions} name="instructions" title="Instructions" open={open} onOpen={setOpen} />
				{live.map((s) => (
					<DocRow key={s.name} doc={s} name={s.name} title={s.name} open={open} onOpen={setOpen}>
						<ConfirmButton label={`Delete ${s.name}`} disabled={!canWrite || del.busy} onConfirm={() => void del.run({ workspace, name: s.name, basedOnRevision: s.revision }, `Standard ${s.name} deleted.`)} />
					</DocRow>
				))}
			</List>
			<AddStandard workspace={workspace} all={standards} live={live.map((s) => s.name)} canWrite={canWrite} onAdded={setOpen} onForbidden={() => setForbidden(true)} />
			{current && !current.deleted || open === "instructions" ? <DocEditor key={`${workspace}/${open}`} workspace={workspace} name={open} doc={current} canWrite={canWrite} onForbidden={() => setForbidden(true)} /> : null}
		</>
	);
}

function DocRow({ doc, name, title, open, onOpen, children }: { doc: Meta | null; name: string; title: string; open: string; onOpen: (n: string) => void; children?: ReactNode }): ReactNode {
	return (
		<Row title={title} detail={doc ? `r${doc.revision} · ${doc.updatedBy} · ${doc.updatedAt}` : "Not written yet"} highlight={open === name} status={<Chip>{doc ? `r${doc.revision}` : "empty"}</Chip>}>
			<Button label={`Open ${title}`} onClick={() => onOpen(name)}>{open === name ? "Open" : "Edit"}</Button>
			{children}
		</Row>
	);
}

function AddStandard({ workspace, all, live, canWrite, onAdded, onForbidden }: { workspace: string; all: Meta[]; live: string[]; canWrite: boolean; onAdded: (n: string) => void; onForbidden: () => void }): ReactNode {
	const [name, setName] = useState("");
	const [done, setDone] = useState(0); // remounts the (uncontrolled) field to clear it
	const put = useNoticed(usePutDoc());
	const error = name === "" ? null : standardNameError(name, live);
	return (
		<form
			className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm"
			onSubmit={(e) => {
				e.preventDefault();
				if (standardNameError(name, live)) return;
				// A deleted standard of that name keeps its tombstone revision: write on top of it.
				const base = all.find((s) => s.name === name)?.revision ?? 0;
				void put.run({ workspace, name, text: "", basedOnRevision: base }, `Standard ${name} added.`, () => { setName(""); setDone((n) => n + 1); onAdded(name); }).then((ok) => { if (!ok) onForbidden(); });
			}}
		>
			<input aria-label="Standard name" placeholder="New standard name" className={field} key={done} defaultValue="" onInput={(e) => setName(e.currentTarget.value)} />
			<Button type="submit" disabled={!canWrite || put.busy || name === "" || error !== null}>Add standard</Button>
			{error ? <span role="alert" className="w-full text-xs text-destructive">{error}</span> : null}
			{!error ? <Notice notice={put.notice} /> : null}
		</form>
	);
}

type Conflict = { revision: number; text: string; updatedBy: string };

function DocEditor({ workspace, name, doc, canWrite, onForbidden }: { workspace: string; name: string; doc: Meta | null; canWrite: boolean; onForbidden: () => void }): ReactNode {
	const api = useRuntime().client.api;
	const saved = doc?.text ?? "";
	const base = doc?.revision ?? 0;
	// Uncontrolled field (the console's other editors do the same): the box holds the text, `draft` follows it for the counter and the dirty check.
	const area = useRef<HTMLTextAreaElement | null>(null);
	const [draft, setDraft] = useState(saved);
	const put0 = (t: string): void => { if (area.current) area.current.value = t; setDraft(t); };
	const [conflict, setConflict] = useState<Conflict | null>(null);
	const [history, setHistory] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const put = usePutDoc();
	const dirty = draft !== saved;
	// A new revision from elsewhere (the live event) replaces a clean draft; an edited draft stays and meets the 409 on save.
	const synced = useRef(saved);
	useEffect(() => {
		if (draft === synced.current) put0(saved);
		synced.current = saved;
	}, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
	const counter = byteCounter(draft);
	const send = async (text: string, basedOnRevision: number): Promise<void> => {
		setError(null);
		const r = await put.run({ workspace, name, text, basedOnRevision });
		if (r.ok) { setConflict(null); return; }
		if (r.error.code === "conflict") {
			try {
				const now = await api.workspaces.instructionsGet({ path: { id: workspace, name } });
				setConflict({ revision: now.revision, text: now.text, updatedBy: now.updatedBy });
			} catch { setError("Changed elsewhere, and the new text could not be read. Reload and try again."); }
			return;
		}
		if (r.error.code === "forbidden") onForbidden();
		setError(r.error.code === "forbidden" ? "Only the owner can change instructions." : r.error.message);
	};
	return (
		<div className="flex flex-col gap-2 px-4 pt-3 text-sm">
			<label className="font-medium" htmlFor={`doc-${name}`}>{name === "instructions" ? "Instructions" : `Standard: ${name}`}</label>
			<textarea
				id={`doc-${name}`}
				className="min-h-64 w-full rounded-md border border-border bg-transparent p-2 font-mono text-sm"
				ref={area}
				defaultValue={saved}
				readOnly={!canWrite}
				spellCheck={false}
				onInput={(e) => setDraft(e.currentTarget.value)}
			/>
			<div className="flex flex-wrap items-center gap-2">
				<span aria-live="polite" className={counter.over ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{counter.label}{counter.over ? " — too long to save" : ""}</span>
				<Button disabled={!canWrite || put.busy || !dirty || counter.over || conflict !== null} onClick={() => void send(draft, base)}>Save</Button>
				<Button disabled={!dirty} onClick={() => { put0(saved); setConflict(null); }}>Discard changes</Button>
				<Button onClick={() => setHistory((h) => !h)}>{history ? "Hide history" : "History"}</Button>
			</div>
			{error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
			{conflict ? (
				<div role="alert" className="flex flex-col gap-2 rounded-md border border-border p-3">
					<p className="font-medium">Changed elsewhere</p>
					<p className="text-xs text-muted-foreground">{conflict.updatedBy} saved r{conflict.revision} while you were editing. The hub now holds:</p>
					<pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-neutral-500/10 p-2 font-mono text-xs">{conflict.text}</pre>
					<div className="flex flex-wrap gap-2">
						<Button onClick={() => { put0(conflict.text); setConflict(null); }}>Reload theirs</Button>
						<Button danger disabled={!canWrite || put.busy || counter.over} onClick={() => void send(draft, conflict.revision)}>Overwrite with mine</Button>
					</div>
				</div>
			) : null}
			{history ? <History workspace={workspace} name={name} /> : null}
		</div>
	);
}

function History({ workspace, name }: { workspace: string; name: string }): ReactNode {
	const q = useDocRevisions(workspace, name);
	const [shown, setShown] = useState<number | null>(null);
	return (
		<QueryView load={loadOf(q)} loadingText="Loading history…" onRetry={q.refresh}>
			{(d) => {
				if (d.items.length === 0) return <StateBlock kind="empty" text="No earlier revisions." />;
				const open = d.items.find((i) => i.revision === shown);
				return (
					<>
						<List label="Revisions">
							{d.items.map((i) => (
								<Row key={i.revision} title={`r${i.revision}`} detail={`${i.updatedBy} · ${i.updatedAt} · ${i.bytes} bytes${i.deleted ? " · deleted" : ""}`}>
									<Button label={`View r${i.revision}`} onClick={() => setShown(shown === i.revision ? null : i.revision)}>{shown === i.revision ? "Hide" : "View"}</Button>
								</Row>
							))}
						</List>
						{open ? <pre aria-label={`Text of r${open.revision}`} className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-neutral-500/10 p-2 font-mono text-xs">{open.text}</pre> : null}
					</>
				);
			}}
		</QueryView>
	);
}
