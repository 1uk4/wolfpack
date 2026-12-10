"use client";
import { useEffect, useState, type ReactNode } from "react";
import { Archive, ArrowRightLeft, CircleHelp, GitMerge, GraduationCap, type LucideIcon } from "lucide-react";
import { APPROVAL_KINDS, type ApprovalKind } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { QueryView } from "../../../shared/query/query-view";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { useWorkFacts } from "../../../shared/app/work-facts";
import { Button, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { shortWorkId } from "../../../shared/ui/work-id";
import type { LoadWorkFacts } from "../../../shared/ui/work-id-chip";
import { explainWorkError, useApprovals, useDecideRequest } from "../api";
import { workLinks } from "../links";
import type { ApprovalRow } from "../../../shared/sdk";
import { Notice } from "./notice";
import { Item } from "../../../shared/shell/needs-you-item";
import { useFrameNeedsYou, useFramePresence } from "../../../shared/shell/frame-data";
import { OrchestratorMark, wolfHex } from "../../../shared/shell/sidebar-parts";
import { ageText } from "../../../shared/shell/needs-you-model";

const KIND_TEXT: Record<ApprovalKind, string> = { graduate: "Graduate into the KB", archive: "Archive", reassign: "Reassign", conflict: "Resolve a conflict" };
const KIND_BADGE: Record<ApprovalKind, { Icon: LucideIcon; tone: string }> = {
	graduate: { Icon: GraduationCap, tone: "border-status-online/40 bg-status-online/10 text-status-online" },
	archive: { Icon: Archive, tone: "border-status-error/40 bg-status-error/10 text-status-error" },
	reassign: { Icon: ArrowRightLeft, tone: "border-thread-accent/40 bg-thread-accent/10 text-thread-accent" },
	conflict: { Icon: GitMerge, tone: "border-status-attention/40 bg-status-attention/10 text-status-attention" },
};
const isKind = (k: string): k is ApprovalKind => (APPROVAL_KINDS as readonly string[]).includes(k);

/** The request kind as an icon-only coloured pill; the label is its aria-label and hover text. */
export function KindBadge({ kind }: { kind: string }): ReactNode {
	const known = isKind(kind);
	const { Icon, tone } = known ? KIND_BADGE[kind] : { Icon: CircleHelp, tone: "border-border text-muted-foreground" };
	const label = known ? KIND_TEXT[kind] : kind;
	return <span role="img" aria-label={label} title={label} data-kind={kind} className={`inline-flex items-center rounded-full border px-2 py-0.5 ${tone}`}><Icon aria-hidden className="size-3.5" /></span>;
}

/** The request's work item by its title (the short id until it loads, or when the hub does not know it); the full id is the hover text. */
function RequestTitle({ id, load }: { id: string; load: LoadWorkFacts }): ReactNode {
	const [title, setTitle] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		load(id).then((f) => { if (live) setTitle(f?.title ?? null); }, () => {});
		return () => { live = false; };
	}, [id, load]);
	return <a data-testid="request-title" href={workLinks.item(id)} title={id} className="min-w-0 truncate font-medium hover:underline">{title ?? shortWorkId(id)}</a>;
}

/** Pending requests wolves filed for the owner. Approve and reject are owner actions: a non-owner sees the hub's refusal. */
export function ApprovalsView(): ReactNode {
	const q = useApprovals();
	const { busy, notice, run } = useNoticed(useDecideRequest(), explainWorkError);
	const writes = useWritesEnabled();
	const [inflight, setInflight] = useState<{ rid: string; decision: "approve" | "reject" } | null>(null);
	const decide = async (r: ApprovalRow, decision: "approve" | "reject"): Promise<void> => {
		setInflight({ rid: r.id, decision });
		try { await run({ rid: r.id, decision }, decision === "approve" ? "Approved." : "Rejected."); } finally { setInflight(null); }
	};
	return (
		<>
			{/* Outside the list: the note stays when the settled request was the last one. */}
			<Notice notice={notice} />
			<WaitingCards />
			<QueryView load={loadOf(q)} loadingText="Loading requests…" onRetry={q.refresh}>
				{(rows) => (rows.length === 0 ? <StateBlock kind="empty" text="Nothing is waiting for approval." /> : (
					<Requests rows={rows} off={!writes || busy} inflight={inflight}
						approve={(r) => void decide(r, "approve")}
						reject={(r) => void decide(r, "reject")} />
				))}
			</QueryView>
		</>
	);
}

function Requests({ rows, off, inflight, approve, reject }: { rows: ApprovalRow[]; off: boolean; inflight: { rid: string; decision: "approve" | "reject" } | null; approve: (r: ApprovalRow) => void; reject: (r: ApprovalRow) => void }): ReactNode {
	const facts = useWorkFacts();
	const presence = useFramePresence().load;
	const color = (wolf: string): string | undefined => wolfHex(presence.status === "ready" ? presence.data.find((w) => w.name === wolf)?.color : undefined);
	const now = Date.now();
	return (
		<List label="Requests">
			{rows.map((r) => (
				<Row
					key={r.id}
					title={<span className="flex min-w-0 items-center gap-2"><KindBadge kind={r.kind} /><RequestTitle id={r.workId} load={facts} /></span>}
					detail={(
						<span className="flex min-w-0 items-center gap-1.5">
							<span data-testid="request-by" className="flex items-center gap-1"><OrchestratorMark hex={color(r.requestedBy.wolf)} />{r.requestedBy.wolf}</span>
							{r.target ? <span>· to {r.target}</span> : null}
							<span title={r.requestedAt.slice(0, 16).replace("T", " ")}>· {ageText(r.requestedAt, now)}</span>
						</span>
					)}
				>
					<Button disabled={off} busy={inflight?.rid === r.id && inflight.decision === "approve"} onClick={() => approve(r)}>Approve</Button>
					<ConfirmButton label="Reject" disabled={off} busy={inflight?.rid === r.id && inflight.decision === "reject"} onConfirm={() => reject(r)} />
				</Row>
			))}
		</List>
	);
}

/** Cards wolves are waiting on: each row links to its thread (a card has no approve or reject). */
function WaitingCards(): ReactNode {
	const { load } = useFrameNeedsYou();
	const cards = load.status === "ready" ? load.data.items.filter((i) => i.kind === "card") : [];
	if (cards.length === 0) return null;
	return (
		<ul aria-label="Waiting cards" className="mb-3 flex flex-col divide-y divide-border/40 rounded-xl border border-border/60">
			{cards.map((c) => {
				const id = c.hostThreadId ?? c.threadId;
				return <Item key={c.key} item={c} href={id ? `#/threads?id=${encodeURIComponent(id)}` : null} canAct={false} now={Date.now()} />;
			})}
		</ul>
	);
}
