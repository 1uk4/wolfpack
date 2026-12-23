"use client";
// The Knowledge page's dock: maps the #/kb hash (`?tab`) onto the shared PanelHost. Its scope follows the graph selection (scopeForNode). The page collects the views through usePanelViews.
import type { ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import type { PanelView } from "../../../shared/manifest";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { PanelHost } from "../../../shared/panel-host";
import { KB_PATH } from "../../../shared/panel-scope";
import { nodeAction, scopeForNode } from "../model/panel-selection";

type Thread = { id: string; wolf: string; workNode?: string | null };

export function KnowledgeDock({
  views,
  open,
  onClose,
  focusNode,
  onFocusNode,
  layout,
  peek,
  onPeekToggle,
  threads = [],
}: {
  peek?: boolean;
  onPeekToggle?: () => void;
  layout?: "side" | "bottom";
  views: readonly PanelView[];
  open: boolean;
  onClose: () => void;
  focusNode: string | null;
  onFocusNode: (id: string) => void;
  threads?: readonly Thread[];
}): ReactNode {
  const query = useHashQuery();
  const scope = scopeForNode(
    focusNode,
    threads.map((t) => ({ ...t, workNode: t.workNode ?? null })),
  );
  const found = nodeAction(focusNode, threads);
  const extra = found ? (
    <a
      href={found.href}
      className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-transparent bg-foreground/10 px-3 text-sm outline-none focus-visible:border-ring"
    >
      <MessageSquare className="size-4" aria-hidden />
      Open thread
    </a>
  ) : null;
  const toTab = (id: string) => {
    const q = new URLSearchParams(query);
    q.set("tab", id);
    goTo(`#${KB_PATH}?${q.toString()}`);
  };
  return (
    <PanelHost
      title="Knowledge"
      views={views}
      open={open}
      onClose={onClose}
      layout={layout}
      peek={peek}
      onPeekToggle={onPeekToggle}
      tab={query.get("tab") ?? undefined}
      onTabChange={toTab}
      scope={scope}
      focusNode={focusNode}
      onFocusNode={onFocusNode}
      extra={extra}
    />
  );
}
