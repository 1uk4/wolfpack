"use client";
import { BookOpen, ListTree, Pin as PinIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useLayoutOptional, usePaneIndex } from "../../../shared/panes/pane-context";
import { hashRoute } from "../../../shared/manifest";
import { openPanel } from "../model/panel-host";

const KIND_ICON: Record<string, LucideIcon> = { work: ListTree, kb: BookOpen };

/** The pane route a show_view object opens: work item or KB entry. A frame has no pane page: it opens in the thread viewer (null here). */
export function viewRoute(d: { kind?: string; id?: string }): string | null {
  if (typeof d.id !== "string") return null;
  if (d.kind === "work") return hashRoute("/work", { id: d.id }).slice(1);
  if (d.kind === "kb") return hashRoute("/kb/entry", { id: d.id }).slice(1);
  return null;
}

/**
 * One-line transcript card of a show_view object: "Opened <title or id>". A tap opens the thing in the pane BESIDE this one.
 * A wolf never changes the layout: the card is only an invitation, the owner's tap does it.
 */
export function ViewCard({
  data,
  threadId,
}: {
  data: unknown;
  /** The thread this card sits in: where a tap goes when no viewer panel is mounted (floating bar, other pages, phone). */ threadId?: string;
}): ReactNode {
  const layout = useLayoutOptional();
  const index = usePaneIndex();
  const d = data as { kind?: string; id?: string; title?: string; rev?: number } | undefined;
  if (!d || typeof d.kind !== "string" || typeof d.id !== "string") return null;
  const Icon = KIND_ICON[d.kind] ?? PinIcon;
  const label = d.title ?? d.id;
  const route = viewRoute(d);
  // TH-08.4: the viewer panel first; with no thread host (or a kind it cannot open) the pane beside this one.
  const open = () => {
    if (openPanel("viewer", { kind: d.kind, id: d.id, ...(d.title ? { title: d.title } : {}), ...(typeof d.rev === "number" ? { rev: d.rev } : {}) })) return;
    // No panel here: the thread's own page, with the viewer open on this object (useViewerUrl merges `view` on load).
    if (d.kind === "frame" && threadId) {
      window.location.hash = hashRoute("/threads", { id: threadId, view: `${d.kind}:${d.id}` });
      return;
    }
    if (route && layout) layout.ctl.openInOther(index ?? layout.layout.focus, route);
  };
  return (
    <button
      type="button"
      data-testid="view-card"
      title={label}
      onClick={open}
      className="my-1 flex min-h-11 max-w-full self-start items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1 text-xs text-card-foreground hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
    >
      <Icon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">Opened {label}</span>
    </button>
  );
}
