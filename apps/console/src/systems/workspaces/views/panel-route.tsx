"use client";
import type { ReactNode } from "react";
import { DEMO_THREADS } from "../../../shared/workspaces/fixtures";
import { StateBlock } from "../../../shared/ui/page";
import { usePanelLive } from "./panel-live";
import { OpenLink, ThreadWorkspacePanel } from "./thread-panel";

/** The phone's full-screen Workspace panel: `#/workspace-changes?wolf=&thread=` (demo: `?demo=1&thread=t-kb`, the wolf is found from the fixtures). */
export function WorkspacePanelPage(): ReactNode {
  const q = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
  const thread = q.get("thread");
  const demoWolf = Object.entries(DEMO_THREADS).find(([, ts]) => ts.some((t) => t.id === thread))?.[0];
  const wolf = q.get("wolf") ?? (q.get("demo") === "1" ? demoWolf : undefined);
  if (!thread || !wolf) return <StateBlock kind="empty" text="Open the Workspace panel from a thread." />;
  return (
    <ThreadWorkspacePanel
      wolf={wolf}
      threadId={thread}
      sheet
      onClose={() => (window.history.length > 1 ? window.history.back() : (window.location.hash = `#/threads?id=${encodeURIComponent(thread)}`))}
    />
  );
}

/** Pane-header actions of the phone route: the live dot and the link to the full page. */
export function WorkspacePanelActions(): ReactNode {
  const live = usePanelLive();
  const q = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
  const href = `#/workspaces?thread=${encodeURIComponent(q.get("thread") ?? "")}${q.get("demo") === "1" ? "&demo=1" : ""}`;
  return (
    <>
      {live ? (
        <span role="status" className="flex items-center gap-1.5 text-xs">
          <span className="size-2 animate-pulse rounded-full bg-ring" />
          live
        </span>
      ) : null}
      <OpenLink href={href} />
    </>
  );
}
