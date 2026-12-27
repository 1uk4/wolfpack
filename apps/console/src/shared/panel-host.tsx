"use client";
// The shared panel host: the docked Activity / Memory / Knowledge panel any page mounts with a scope. Controlled: the page owns tab and scope.
// The views are the panels of the knowledge nav group (usePanelViews(prefs, "knowledge")); a thread page mounts it the way a thread page does (pinned in tests/shared/panel-host.test.tsx):
//   const p = useLocalPanelState({ wolf, feature });
//   <PanelHost title="Thread panel" views={views} open={open} onClose={close} {...p} knowledgeLink />
// Layout: the tab row is the header; the body is the page's extra controls, then the view.
import { NoPaneHeader } from "./panes/pane-header";
import { BookOpen } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { PanelView } from "./manifest";
import { knowledgeHref, type PanelScope } from "./panel-scope";
import { SidePanel } from "./ui/side-panel";
import { Tabs } from "./ui/tabs";

export interface PanelHostProps {
  views: readonly PanelView[];
  open: boolean;
  onClose: () => void;
  tab: string | undefined;
  onTabChange: (id: string) => void;
  /** What the panel shows: the page fixes it (a thread's {wolf, feature}, or the graph selection). */
  scope: PanelScope;
  /** @deprecated The scope is fixed by the page (the thread, or the graph selection); ignored. */
  onScopeChange?: (s: PanelScope) => void;
  /** @deprecated Ignored: there is no scope control to return from. */
  scopeOptions?: PanelScope;
  focusNode?: string | null;
  onFocusNode?: (id: string) => void;
  /** Show "Open in Knowledge" (off on the Knowledge page itself). */
  knowledgeLink?: boolean;
  layout?: "side" | "bottom";
  /** Extra controls below the scope row (the graph's node action). */
  extra?: ReactNode;
  /** Names the panel for assistive tech and its tab row. Default "Panel". */
  title?: string;
  /** Show as a right-edge sheet over the host (a narrow pane) instead of docked beside it. */
  overlay?: boolean;
  /** Phone bottom sheet: lowered to a short sheet that leaves the page visible (see Sheet). */
  peek?: boolean;
  onPeekToggle?: () => void;
}

/** Local tab state for a page that keeps it in memory; the scope is the page's, passed through. The tab defaults to the first view and resets when the thread (wolf or feature) changes. */
export function useLocalPanelState(scope: PanelScope = {}): { tab: string | undefined; onTabChange: (id: string) => void; scope: PanelScope } {
  const [tab, onTabChange] = useState<string | undefined>(undefined);
  const { wolf, feature } = scope;
  const [seen, setSeen] = useState({ wolf, feature });
  if (seen.wolf !== wolf || seen.feature !== feature) {
    setSeen({ wolf, feature });
    onTabChange(undefined);
  }
  return { tab, onTabChange, scope };
}

const FOCUS = "outline-none border border-transparent focus-visible:border-ring";

export function PanelHost({
  views,
  open,
  onClose,
  tab,
  onTabChange,
  scope,
  focusNode,
  onFocusNode,
  knowledgeLink,
  layout,
  extra,
  title = "Panel",
  overlay,
  peek,
  onPeekToggle,
}: PanelHostProps): ReactNode {
  if (views.length === 0) return null;
  const active = views.find((v) => v.id === tab) ?? views[0]!;
  const View = active.view;
  const header = (
    <div className="flex min-w-0 items-center gap-2">
      <div className="min-w-0 flex-1">
        <Tabs label={`${title} tabs`} variant="segmented" value={active.id} onChange={onTabChange} items={views.map((v) => ({ id: v.id, label: v.label }))} />
      </div>
      {knowledgeLink ? (
        <a
          href={knowledgeHref(active.id, scope)}
          aria-label="Open in Knowledge"
          title="Open in Knowledge"
          className={`inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-foreground/10 ${FOCUS}`}
        >
          <BookOpen className="size-4" aria-hidden />
        </a>
      ) : null}
    </div>
  );
  return (
    <SidePanel open={open} onClose={onClose} title={title} layout={layout} overlay={overlay} header={header} peek={peek} onPeekToggle={onPeekToggle}>
      {extra ? <div className="mb-3 flex flex-wrap items-center gap-2">{extra}</div> : null}
      <NoPaneHeader>
        <View docked scope={scope} focusNode={focusNode ?? undefined} onFocusNode={onFocusNode} />
      </NoPaneHeader>
    </SidePanel>
  );
}
