"use client";
import { useRef, type ReactNode } from "react";
import { usePendingToolAsks } from "../../../shared/query/tool-asks-hooks";
import { ToolAskPanel } from "../../../shared/tool-ask/tool-ask-panel";

export function useToolCalls(): string[] {
  const seen = useRef(new Set<string>()).current;
  for (const id of usePendingToolAsks()) seen.add(id);
  return [...seen];
}

export function ToolCalls({ ids }: { ids: string[] }): ReactNode {
  if (ids.length === 0) return null;
  return (
    <ul aria-label="Tool calls" className="mb-3 flex flex-col divide-y divide-border/40 rounded-xl border border-border/60">
      {ids.map((id) => (
        <li key={id}>
          <ToolAskPanel askId={id} />
        </li>
      ))}
    </ul>
  );
}
