"use client";
import type { ReactNode } from "react";
import { parseObjectData } from "@wolfpack/protocol/objects";
import { hashRoute } from "../../../../shared/manifest";
import { isFullWorkId } from "../../../../shared/ui/work-id";
import { PlanGraph } from "../plan-graph";
import { ObjectFrame, type ObjectCardProps } from "./object-frame";

const openWork = (id: string): void => {
  window.location.hash = hashRoute("/work", { id });
};

/** A plan/task graph object drawn as the shared graph. A node whose id is a work item id opens that item; any other node (a free-form step id) does nothing. */
export function PlanGraphCard({ objectId, rev, data }: ObjectCardProps): ReactNode {
  const g = parseObjectData("graph", data);
  if (!g) return null;
  const done = g.nodes.filter((n) => n.status === "done").length;
  const detailed = g.nodes.filter((n) => n.detail);
  return (
    <ObjectFrame
      testId="plan-graph-card"
      objectId={objectId}
      rev={rev}
      label="Graph"
      extra={
        <span data-testid="graph-progress" className="normal-case tracking-normal">
          {done}/{g.nodes.length} done
        </span>
      }
    >
      {g.title && <div className="mb-2 text-sm font-medium">{g.title}</div>}
      <PlanGraph
        graph={g}
        onNodeClick={(id) => {
          if (isFullWorkId(id)) openWork(id);
        }}
      />
      {detailed.length > 0 && (
        <details className="mt-2 text-xs" data-testid="graph-details">
          <summary className="min-h-11 cursor-pointer text-muted-foreground">Details</summary>
          <ul className="mt-1 flex flex-col gap-1">
            {detailed.map((n) => (
              <li key={n.id}>
                <span className="font-medium">{n.label}</span>: {n.detail}
              </li>
            ))}
          </ul>
        </details>
      )}
    </ObjectFrame>
  );
}
