"use client";
import { type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { QueryView } from "../../../shared/query/query-view";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { useWorkFacts } from "../../../shared/app/work-facts";
import { Button, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { WorkIdChip } from "../../../shared/ui/work-id-chip";
import { explainWorkError, useApprovals, useDecideRequest } from "../api";
import { workLinks } from "../links";
import type { ApprovalRow } from "../../../shared/sdk";
import { Notice } from "./notice";

const KIND_TEXT: Record<string, string> = { graduate: "Graduate into the KB", archive: "Archive", reassign: "Reassign", conflict: "Resolve a conflict" };

/** Pending requests wolves filed for the owner. Approve and reject are owner actions: a non-owner sees the hub's refusal. */
export function ApprovalsView(): ReactNode {
	const q = useApprovals();
	const { busy, notice, run } = useNoticed(useDecideRequest(), explainWorkError);
	const writes = useWritesEnabled();
	return (
		<>
			{/* Outside the list: the note stays when the settled request was the last one. */}
			<Notice notice={notice} />
			<QueryView load={loadOf(q)} loadingText="Loading requests…" onRetry={q.refresh}>
				{(rows) => (rows.length === 0 ? <StateBlock kind="empty" text="Nothing is waiting for approval." /> : (
					<Requests rows={rows} off={!writes || busy}
						approve={(r) => void run({ rid: r.id, decision: "approve" }, "Approved.")}
						reject={(r) => void run({ rid: r.id, decision: "reject" }, "Rejected.")} />
				))}
			</QueryView>
		</>
	);
}

function Requests({ rows, off, approve, reject }: { rows: ApprovalRow[]; off: boolean; approve: (r: ApprovalRow) => void; reject: (r: ApprovalRow) => void }): ReactNode {
	const facts = useWorkFacts();
	return (
		<List label="Requests">
			{rows.map((r) => (
				<Row
					key={r.id}
					title={<span className="flex flex-wrap items-center gap-2">{KIND_TEXT[r.kind] ?? r.kind}<WorkIdChip id={r.workId} href={workLinks.item(r.workId)} load={facts} /></span>}
					detail={[`from ${r.requestedBy.wolf}`, r.target ? `to ${r.target}` : "", r.requestedAt.slice(0, 16).replace("T", " ")].filter(Boolean).join(" · ")}
				>
					<Button disabled={off} onClick={() => approve(r)}>Approve</Button>
					<ConfirmButton label="Reject" disabled={off} onConfirm={() => reject(r)} />
				</Row>
			))}
		</List>
	);
}
