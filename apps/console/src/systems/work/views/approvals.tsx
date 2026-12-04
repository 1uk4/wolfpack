"use client";
import { type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { LoadView } from "../../../shared/app/load-view";
import { useAction } from "../../../shared/app/use-action";
import { useWorkFacts } from "../../../shared/app/work-facts";
import { Button, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { WorkIdChip } from "../../../shared/ui/work-id-chip";
import { useApprovals, useWorkApi } from "../api";
import { workLinks } from "../links";
import type { ApprovalRow } from "../../../shared/sdk";
import { Notice } from "./notice";

const KIND_TEXT: Record<string, string> = { graduate: "Graduate into the KB", archive: "Archive", reassign: "Reassign", conflict: "Resolve a conflict" };

/** Pending requests wolves filed for the owner. Approve and reject are owner actions: a non-owner sees the hub's refusal. */
export function ApprovalsView(): ReactNode {
	const { load, reload } = useApprovals();
	const api = useWorkApi();
	const writes = useWritesEnabled();
	const { busy, notice, run } = useAction(reload);
	/** A 409 reads "Already settled" only when the request is no longer pending; any other conflict shows the hub's own text. */
	const settle = (rid: string, okText: string, fn: () => Promise<unknown>): void =>
		run(okText, async () => {
			try {
				await fn();
			} catch (e) {
				if ((e as { code?: string } | null)?.code === "conflict") {
					const still = await api.work.listRequests().then((l) => l.requests.some((r) => r.id === rid && r.status === "pending"), () => true);
					reload();
					throw new Error(still && e instanceof Error ? e.message : "Already settled by someone else.");
				}
				throw e;
			}
		});
	return (
		<>
			{/* Outside the list: the note stays when the settled request was the last one. */}
			<Notice notice={notice} />
			<LoadView load={load} loadingText="Loading requests…" onRetry={reload}>
				{(rows) => (rows.length === 0 ? <StateBlock kind="empty" text="Nothing is waiting for approval." /> : (
					<Requests rows={rows} off={!writes || busy}
						approve={(r) => settle(r.id, "Approved.", () => api.work.approveRequest({ path: { rid: r.id } }))}
						reject={(r) => settle(r.id, "Rejected.", () => api.work.rejectRequest({ path: { rid: r.id }, body: {} }))} />
				))}
			</LoadView>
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
