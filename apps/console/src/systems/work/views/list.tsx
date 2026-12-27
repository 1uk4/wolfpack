"use client";
import { useEffect, useState, type ReactNode } from "react";
import { QueryView } from "../../../shared/query/query-view";
import { hashRoute } from "../../../shared/manifest";
import { usePaneHeader } from "../../../shared/panes/pane-header";
import { goTo } from "../../../shared/shell/route-seam";
import { StateBlock } from "../../../shared/ui/page";
import { loadOf } from "../../../shared/query/hooks";
import { useWorkspaces } from "../api";
import { WorkTable } from "./table";

const WORKSPACE_KEY = "wolfpack:work-view-domain";

/** The remembered workspace (the owner's last pick). */
function remembered(): string | null {
  try {
    return localStorage.getItem(WORKSPACE_KEY);
  } catch {
    return null;
  }
}

/** The list: a workspace picker and the Work table. The URL's `workspace` wins, then the pick kept on this device, then the first workspace. */
export function WorkListView({
  workspace,
  lead,
}: {
  workspace: string | null;
  /** The Items · Workspaces pair, drawn first in the header status slot. */ lead?: ReactNode;
}): ReactNode {
  const spaces = useWorkspaces();
  const [count, setCount] = useState<number | null>(null);
  usePaneHeader({
    status: (
      <>
        {lead}
        {count === null ? null : (
          <span className="text-xs text-muted-foreground">
            {count} {count === 1 ? "item" : "items"}
          </span>
        )}
      </>
    ),
  });
  return (
    <QueryView load={loadOf(spaces)} loadingText="Loading workspaces…" onRetry={spaces.refresh}>
      {(options) => {
        const known = (id: string | null): string | undefined => options.find((o) => o.id === id)?.id;
        const current = known(workspace) ?? known(remembered()) ?? options[0]?.id ?? null;
        if (current === null) return <StateBlock kind="empty" text="No workspaces yet." />;
        return <Pick current={current} options={options} onCount={setCount} />;
      }}
    </QueryView>
  );
}

function Pick({ current, options, onCount }: { current: string; options: { id: string; label: string }[]; onCount: (n: number | null) => void }): ReactNode {
  useEffect(() => {
    try {
      localStorage.setItem(WORKSPACE_KEY, current);
    } catch {
      // storage blocked: the pick is just not remembered
    }
  }, [current]);
  // Changing the workspace starts over: the key resets the table's open rows, search and sort.
  return <WorkTable key={current} workspace={current} options={options} onWorkspace={(id) => goTo(hashRoute("/work", { workspace: id }))} onCount={onCount} />;
}
