"use client";
import type { ReactNode } from "react";
import { parseObjectData } from "@wolfpack/protocol/objects";
import { cn } from "../../../../shared/ui/cn";
import { WorkIdChip } from "../../../../shared/ui/work-id-chip";
import { isFullWorkId } from "../../../../shared/ui/work-id";
import { planLevels } from "../../model/object-plan-layout";
import { ObjectFrame, type ObjectCardProps } from "./ObjectFrame";

const STATUS: Record<string, string> = { todo: "border-border text-muted-foreground", doing: "border-primary text-foreground", done: "border-primary bg-primary/10 text-foreground", blocked: "border-destructive text-destructive", skipped: "border-border text-muted-foreground line-through" };

/** A plan/task graph object: nodes by dependency level, each with its status; a node that is a work item id shows as a chip. */
export function PlanGraphCard({ objectId, rev, data }: ObjectCardProps): ReactNode {
	const g = parseObjectData("graph", data);
	if (!g) return null;
	const done = g.nodes.filter((n) => n.status === "done").length;
	const detailed = g.nodes.filter((n) => n.detail);
	return (
		<ObjectFrame testId="plan-graph-card" objectId={objectId} rev={rev} label="Graph" extra={<span data-testid="graph-progress" className="normal-case tracking-normal">{done}/{g.nodes.length} done</span>}>
			{g.title && <div className="mb-2 text-sm font-medium">{g.title}</div>}
			<ol className="flex flex-col gap-2">
				{planLevels(g).map((level, i) => (
					<li key={i} data-testid="graph-level" className="flex flex-wrap gap-1.5">
						{level.map((n) => (
							<span key={n.id} data-testid="graph-node" data-status={n.status} className={cn("inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs", STATUS[n.status])}>
								{n.label}
								{isFullWorkId(n.id) && <WorkIdChip id={n.id} />}
							</span>
						))}
					</li>
				))}
			</ol>
			{detailed.length > 0 && (
				<details className="mt-2 text-xs" data-testid="graph-details">
					<summary className="min-h-11 cursor-pointer text-muted-foreground">Details</summary>
					<ul className="mt-1 flex flex-col gap-1">
						{detailed.map((n) => <li key={n.id}><span className="font-medium">{n.label}</span>: {n.detail}</li>)}
					</ul>
				</details>
			)}
		</ObjectFrame>
	);
}
